// The real shell, with its `transition` and its effect runners wrapped, so a
// test can see the last state `transition` returned, the commands it was given
// and which effects are running, and so that the shell's own bookkeeping can be checked against the
// state (`shellMismatches`). The shell is not changed: it is given wrapped
// functions. It imports `createRuntimeShell` from its file, because the
// shell's entry exports only `createGridRuntime`, which takes no `transition`.
//
// It also says law 2 (results come later) a second time: `transition` is not
// entered while a call of it is in progress, and no result arrives for a ticket
// that was never started. The shell keeps both itself, by refusing a command
// from inside `transition` and by making each `emit` when it starts an effect,
// so today's shell cannot be made to break either and no test does. If a
// changed shell did, it would catch the throw as a fault or as a failed effect,
// so the wrapper keeps what it threw and `state()` and `running()` throw it again.
//
// The runners it is given report a failure with `emit`. One that throws when it
// is started returns nothing to cancel, so the wrapper cannot see the shell let
// go of it, and `running` holds its ticket for good.

import type { EffectResult, GridEffect, Ticket } from "../src/core/effects";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridState,
  type GridStructure,
  type SourceAbilities,
} from "../src/core/transition";
import { createRuntimeShell, type EffectRunners, type RuntimeShell } from "../src/shell/runtime-shell";
import { READ_ONLY } from "./source-abilities";

export type RecordedShellOptions = {
  readonly structure: GridStructure;
  readonly areDetailsExpandedByDefault: boolean;
  /** Left out, nothing can be written. */
  readonly abilities?: SourceAbilities;
  /** How each kind of effect is done. The model source's `resultOf` is for a runner to call, at once or when the test says. */
  readonly effectRunners: EffectRunners;
};

export type RecordedShell = {
  readonly shell: RuntimeShell;
  /** What `transition` last returned: the state the shell holds. */
  state(): GridState;
  /** Every command `transition` was given, oldest first, by whichever method of the shell. */
  commands(): readonly GridCommand[];
  /** The tickets of the effects started and not cancelled yet. */
  running(): ReadonlySet<Ticket>;
};

type Runner = (effect: GridEffect, emit: (result: EffectResult) => void) => () => void;

export function createRecordedShell({
  structure,
  areDetailsExpandedByDefault,
  abilities = READ_ONLY,
  effectRunners,
}: RecordedShellOptions): RecordedShell {
  let state = createGridState(structure, areDetailsExpandedByDefault, abilities);
  let isInTransition = false;
  let lawBroken: Error | undefined;
  const breakLaw = (message: string): never => {
    lawBroken ??= new Error(message);
    throw lawBroken;
  };
  const commands: GridCommand[] = [];
  const started = new Set<Ticket>();
  const running = new Set<Ticket>();

  const recordedTransition: typeof transition = (before, input) => {
    if (isInTransition) breakLaw("`transition` was entered while a call of it was in progress");
    if (input.kind === "result" && !started.has(input.ticket)) {
      breakLaw(`A result arrived for ticket ${input.ticket}, which was never started`);
    }
    if (input.kind === "command") commands.push(input.command);
    isInTransition = true;
    try {
      const made = transition(before, input);
      state = made.state;
      return made;
    } finally {
      isInTransition = false;
    }
  };

  /** The shell starts an effect with the state that lists it as the last one `transition` returned, but a runner is not told its ticket. */
  const listedTicketOf = (effect: GridEffect): Ticket => {
    let found: Ticket | undefined;
    state.effects.forEach((listed, ticket) => {
      if (listed === effect) found = ticket;
    });
    return found ?? breakLaw("The shell started an effect that the state does not list");
  };

  const recordedRunners = Object.fromEntries(
    (Object.entries(effectRunners) as [string, Runner][]).map(([kind, run]) => [
      kind,
      (effect: GridEffect, emit: (result: EffectResult) => void) => {
        const ticket = listedTicketOf(effect);
        started.add(ticket);
        running.add(ticket);
        const cancel = run(effect, emit);
        return () => {
          running.delete(ticket);
          cancel();
        };
      },
    ]),
  ) as EffectRunners;

  const shell = createRuntimeShell({
    initialState: state,
    transition: recordedTransition,
    effectRunners: recordedRunners,
  });
  return {
    shell,
    state() {
      if (lawBroken) throw lawBroken;
      return state;
    },
    commands: () => commands,
    running() {
      if (lawBroken) throw lawBroken;
      return running;
    },
  };
}

/** Where the shell and the state differ, in sentences as `brokenRules` gives them: `running` holds exactly the tickets of `state.effects`, which are none once the state is disposed. Empty when they agree. */
export function shellMismatches(state: GridState, running: ReadonlySet<Ticket>): readonly string[] {
  const differences: string[] = [];
  for (const ticket of running) {
    if (!state.effects.has(ticket)) differences.push(`Effect ${ticket} is running but not listed.`);
  }
  state.effects.forEach((_effect, ticket) => {
    if (!running.has(ticket)) differences.push(`Effect ${ticket} is listed but not running.`);
  });
  return differences;
}
