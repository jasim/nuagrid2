// A small, error-isolated callback set (`subscribe` / `notify` / `clear`) with
// predictable behavior when callbacks mutate the set while it is being notified.
//
// Background:
// Think of this as a safe `Set<Fn>` for external callbacks (UI components or
// host event listeners). A naive loop over a `Set` or array breaks when a
// callback throws an error, unsubscribes another callback mid-turn, or adds a
// new callback during notification. This primitive handles those edge cases in
// one place, with zero knowledge of the grid, topics, or state.
//
// Where to use:
// - At the shell's external boundaries: per-topic listeners (inside
//   `topic-watchers.ts`) and host event listeners.
// - Never inside the pure core state modules, which do not use listeners.
//
// How it works:
// - Each `subscribe(fn)` wraps the callback in an `{ listener, active }` record
//   stored in a `Set`, returning an idempotent unsubscribe function that sets
//   `active = false` and deletes the record in O(1).
// - `notify(...args)` snapshots the `Set` at the start of the call and skips
//   any record whose `active` flag was cleared. Each callback runs inside
//   `try/catch`; failures are forwarded to `reportListenerError`.
// - `clear()` marks every record inactive and empties the `Set`, so any saved
//   unsubscribe functions or in-flight notification loops become safe no-ops.
//
// Why it is designed this way:
// - Predictable mid-delivery mutations: unsubscribing a later listener during
//   `notify` prevents it from running, while subscribing a new listener defers
//   it until the next `notify`.
// - O(1) unsubscribe via `Set`: when a user scrolls, hundreds of cells unmount
//   at once; an array's `indexOf` + `splice` would make teardown quadratic.
// - Duplicate callbacks stay independent: subscribing the same function twice
//   produces two separate registrations, matching standard JS listener APIs.
// - Isolated, best-effort error reporting (`onError` ->
//   `globalThis.reportError` -> `console.error`): one buggy listener cannot
//   abort delivery to other listeners or crash the grid command that triggered
//   the notification.

export type ListenerErrorReporter = (error: unknown) => void;

export type ListenerSet<Args extends readonly unknown[]> = {
  subscribe(listener: (...args: Args) => void): () => void;
  notify(...args: Args): void;
  clear(): void;
  size(): number;
};

type ListenerRegistration<Args extends readonly unknown[]> = {
  readonly listener: (...args: Args) => void;
  active: boolean;
};

// Public listeners must not be able to interrupt the state transition that
// notified them. Reporting is best-effort for the same reason: an app reporter,
// the host's global reporter, and console.error are all outside grid control.
export function reportListenerError(
  error: unknown,
  onError?: ListenerErrorReporter,
): void {
  if (onError) {
    try {
      onError(error);
      return;
    } catch {
      // Continue to the environment fallback with the original listener error.
    }
  }

  try {
    const reportError = globalThis.reportError;
    if (typeof reportError === "function") {
      try {
        reportError.call(globalThis, error);
        return;
      } catch {
        // Continue to the final guarded fallback.
      }
    }
  } catch {
    // Access to an environment reporter can itself be user-defined and throw.
  }

  try {
    console.error(error);
  } catch {
    // Listener reporting must never escape into the notifying grid command.
  }
}

export function createListenerSet<Args extends readonly unknown[]>(
  onError?: ListenerErrorReporter,
): ListenerSet<Args> {
  // A Set keeps subscription order and removes in O(1). Every mounted cell
  // subscribes, so when many cells unmount at once (a column window moving)
  // an array's indexOf-and-splice made the unsubscribes quadratic.
  const registrations = new Set<ListenerRegistration<Args>>();

  return {
    subscribe(listener) {
      const registration: ListenerRegistration<Args> = {
        listener,
        active: true,
      };
      registrations.add(registration);

      return () => {
        if (!registration.active) return;
        registration.active = false;
        registrations.delete(registration);
      };
    },

    notify(...args) {
      // A notification turn observes registrations present at its start. An
      // unsubscribe during delivery can still suppress a later registration;
      // a new registration waits until the next turn.
      for (const registration of Array.from(registrations)) {
        if (!registration.active) continue;
        try {
          registration.listener(...args);
        } catch (error) {
          reportListenerError(error, onError);
        }
      }
    },

    clear() {
      for (const registration of registrations) {
        registration.active = false;
      }
      registrations.clear();
    },

    size() {
      return registrations.size;
    },
  };
}
