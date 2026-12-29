// A session is a list of values: a state made by folding steps from
// `createGridState` against a model source. This is the model shell. It runs one
// input through the real `transition` at a time, and a result is only ever a
// later input, never fed in the transition that first listed its effect. It has
// no clock, no promises and no timers.
//
// A session holds the results that are out, because the state alone cannot say:
// it lists the effects it wants, and forgets one whose level closed, though the
// result of that one may still come. So `answer` feeds whatever is out, and it is
// `transition` that drops a result nobody waits for. A result is worked out when
// its effect is first listed, as a data source reads its rows when it is asked:
// rows that change after that are not in it. A commit is the exception: the source
// saves it, and works out its answer, only when that arrives.

import { NO_EFFECTS, type EffectResult, type GridEffect, type GridEffects, type Ticket } from "../src/core/effects";
import { OpenLevels, type GridStructure } from "../src/core/open-levels";
import type { LevelPath, RowNode } from "../src/core/shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridInput,
  type GridState,
  type GridTransition,
} from "../src/core/transition";
import { deepFreeze } from "./deep-freeze";
import { answerEffect, resultOf, putNodes, type CommitAnswer, type ModelSource } from "./model-source";

export type SessionStep =
  | { readonly kind: "command"; readonly command: GridCommand }
  /**
   * Let one result that is out arrive, or a failure in its place. `effectIndex`
   * says which, counted from the oldest: a whole number, 0 or more, 0 if left
   * out, and taken modulo how many are out. Nothing is out: nothing happens.
   * `commitAnswer` is how the source answers if it is a commit: "saved" if left out.
   */
  | {
      readonly kind: "answer";
      readonly isFailure?: boolean;
      readonly effectIndex?: number;
      readonly commitAnswer?: CommitAnswer;
    }
  /** The source's rows at `path` changed, to `nodes` or to failing. */
  | { readonly kind: "rowsChanged"; readonly path: LevelPath; readonly nodes: readonly RowNode[] | "fails" };

export type Session = {
  readonly state: GridState;
  readonly source: ModelSource;
  /** Each input run so far, with what `transition` made of it, oldest first. */
  readonly transitions: readonly { readonly input: GridInput; readonly made: GridTransition }[];
  /** What each effect that has not reported yet will report, oldest first. Its effect may be gone from the state by now. */
  readonly out: readonly { readonly ticket: Ticket; readonly effect: GridEffect; readonly result: EffectResult }[];
};

export function createSession(
  structure: GridStructure,
  areDetailsExpandedByDefault: boolean,
  source: ModelSource,
  areRowsExpandedByDefault = true,
  mountedRows: "all" | "reported" = "all",
): Session {
  const state = deepFreeze(
    createGridState(
      structure,
      areDetailsExpandedByDefault,
      source.abilities,
      areRowsExpandedByDefault,
      {},
      {},
      mountedRows,
    ),
  );
  freezeListedRows(state);
  return { state, source, transitions: [], out: resultsOfStarted(source, NO_EFFECTS, state) };
}

export function advanceSession(session: Session, step: SessionStep): Session {
  switch (step.kind) {
    case "command":
      return run(session, { kind: "command", command: step.command });
    case "answer": {
      if (session.out.length === 0) return session;
      const index = (step.effectIndex ?? 0) % session.out.length;
      const { ticket, effect, result: read } = session.out[index];
      const { source, result } = answerEffect(session.source, effect, read, step);
      return run(
        { ...session, source, out: session.out.filter((_, each) => each !== index) },
        { kind: "result", ticket, result },
      );
    }
    case "rowsChanged": {
      const changed = { ...session, source: putNodes(session.source, step.path, step.nodes) };
      // Only the state knows the ticket of the effect that listens. A grid that has ended has none.
      const listening: Ticket[] = [];
      session.state.effects.forEach((effect, ticket) => effect.kind === "outsideChanges" && listening.push(ticket));
      if (listening.length === 0) return changed;
      // The new nodes may hold other levels below, so any open level below may have changed.
      const change = { path: step.path, changedUnderRowKeys: "all" } as const;
      return run(changed, { kind: "result", ticket: listening[0], result: { kind: "rowsChangedOutside", change } });
    }
  }
}

export function foldSession(session: Session, steps: readonly SessionStep[]): Session {
  return steps.reduce(advanceSession, session);
}

/** Freezes all that `transition` returned, the state with its notices and reply, and the rows of its levels. */
function run(session: Session, input: GridInput): Session {
  const made = deepFreeze(transition(session.state, input));
  freezeListedRows(made.state);
  return {
    ...session,
    state: made.state,
    transitions: [...session.transitions, { input, made }],
    out: [...session.out, ...resultsOfStarted(session.source, session.state.effects, made.state)],
  };
}

/** What the effects that `state` lists and `effectsBefore` did not will report, in the order the difference gives. */
function resultsOfStarted(source: ModelSource, effectsBefore: GridEffects, state: GridState): Session["out"] {
  const { added } = state.effects.diff(effectsBefore);
  return [...added].flatMap(([ticket, effect]) => {
    const result = resultOf(source, effect);
    return result === null ? [] : [{ ticket, effect, result }];
  });
}

/**
 * Freezes the `ListedRows` of each open level, which `deepFreeze` does not reach
 * inside a `PersistentMap`. That costs as many levels as are open on every step, which a
 * test may pay.
 */
function freezeListedRows(state: GridState): void {
  for (const path of OpenLevels.paths(state.openLevels)) deepFreeze(state.rowsByLevel.get(path));
}
