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
// - Implemented as a lightweight class (methods on the prototype, no per-
//   instance closures) with a single-listener fast path: when 0 or 1 listener
//   is subscribed (the common case for mounted grid cells), no `Set` is
//   allocated and `notify()` runs without snapshotting an array.
// - When a second listener subscribes, it promotes to a `Set` of
//   `{ listener, active }` records for O(1) unsubscribe and turn-snapshot
//   semantics via `Array.from`.
// - Each callback runs inside `try/catch`; failures are forwarded to
//   `reportListenerError`.
// - `clear()` marks every record inactive and empties the storage, so any
//   saved unsubscribe functions or in-flight notification loops become safe
//   no-ops.
//
// Why it is designed this way:
// - Low per-cell memory footprint: a non-virtualized grid may mount thousands
//   of cell watchers, each with 1 listener; avoiding a `Set` and 4 method
//   closures per watcher eliminates significant baseline heap overhead.
// - Predictable mid-delivery mutations: unsubscribing a later listener during
//   `notify` prevents it from running, while subscribing a new listener defers
//   it until the next `notify`.
// - O(1) unsubscribe via `Set` when multiple listeners exist: unmounting many
//   subscribers at once never degrades to quadratic array removal.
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

class ListenerSetImpl<Args extends readonly unknown[]>
  implements ListenerSet<Args>
{
  private single: ListenerRegistration<Args> | null = null;
  private many: Set<ListenerRegistration<Args>> | null = null;
  private readonly onError: ListenerErrorReporter | undefined;

  constructor(onError?: ListenerErrorReporter) {
    this.onError = onError;
  }

  subscribe(listener: (...args: Args) => void): () => void {
    const registration: ListenerRegistration<Args> = {
      listener,
      active: true,
    };

    if (this.many !== null) {
      this.many.add(registration);
    } else if (this.single === null) {
      this.single = registration;
    } else {
      const set = new Set<ListenerRegistration<Args>>();
      set.add(this.single);
      set.add(registration);
      this.single = null;
      this.many = set;
    }

    return () => {
      if (!registration.active) return;
      registration.active = false;
      if (this.single === registration) {
        this.single = null;
      } else if (this.many !== null) {
        this.many.delete(registration);
        if (this.many.size === 0) {
          this.many = null;
        }
      }
    };
  }

  notify(...args: Args): void {
    if (this.many === null) {
      const reg = this.single;
      if (reg === null || !reg.active) return;
      try {
        reg.listener(...args);
      } catch (error) {
        reportListenerError(error, this.onError);
      }
      return;
    }

    // A notification turn observes registrations present at its start. An
    // unsubscribe during delivery can still suppress a later registration;
    // a new registration waits until the next turn.
    for (const registration of Array.from(this.many)) {
      if (!registration.active) continue;
      try {
        registration.listener(...args);
      } catch (error) {
        reportListenerError(error, this.onError);
      }
    }
  }

  clear(): void {
    if (this.single !== null) {
      this.single.active = false;
      this.single = null;
    }
    if (this.many !== null) {
      for (const registration of this.many) {
        registration.active = false;
      }
      this.many.clear();
      this.many = null;
    }
  }

  size(): number {
    if (this.many !== null) return this.many.size;
    return this.single !== null ? 1 : 0;
  }
}

export function createListenerSet<Args extends readonly unknown[]>(
  onError?: ListenerErrorReporter,
): ListenerSet<Args> {
  return new ListenerSetImpl<Args>(onError);
}
