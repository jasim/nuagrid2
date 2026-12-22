import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { createFailure, NO_EFFECTS, type EffectResult, type EffectResultOf, type GridEffect } from "../src/core/effects";
import { OpenLevels } from "../src/core/open-levels";
import { LevelPath, RowId } from "../src/core/shared";
import { createGridState, transition, type GridInput, type GridState, type GridTransition } from "../src/core/transition";
import type { EffectRunners } from "../src/shell/runtime-shell";
import {
  customersPath,
  customersWithOneOrder,
  generatedDetailsExpandedByDefault,
  generatedSteps,
  initialSource,
  stepOf,
  structure,
  type GeneratedStep,
} from "./customers-and-orders";
import { brokenLaws, countOf } from "./laws";
import { createModelSource, resultOf, withNodes } from "./model-source";
import { createRecordedShell, shellMatches } from "./recorded-shell";
import { advanceSession, createSession } from "./session";
import { brokenRules } from "./valid";

/** Runs `run` with the clock and the random source replaced by functions that throw. */
function withoutClocksOrRandom<Result>(run: () => Result): Result {
  const refusing = (name: string) => () => {
    throw new Error(`Law 4: ${name} was called`);
  };
  const spies = [
    vi.spyOn(Date, "now").mockImplementation(refusing("Date.now")),
    vi.spyOn(performance, "now").mockImplementation(refusing("performance.now")),
    vi.spyOn(Math, "random").mockImplementation(refusing("Math.random")),
  ];
  try {
    return run();
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
}

describe("the laws of every transition, over generated sessions", () => {
  /** Drives a session through the steps and says each law that a step broke. */
  function problemsOfSession(detailsExpandedByDefault: boolean, steps: readonly GeneratedStep[]): readonly string[] {
    const problems: string[] = brokenRules(createSession(structure, detailsExpandedByDefault, initialSource).state).map((rule) => `Law 7: ${rule}`);
    let session = createSession(structure, detailsExpandedByDefault, initialSource);
    const answers: GridInput[] = [];
    // A ticket names one piece of work: once its effect is dropped, no later effect has it, or a late
    // answer to the old work would be taken for an answer to the new.
    const droppedTickets = new Set<string>();

    steps.forEach((generated, index) => {
      const note = (broken: readonly string[]) => problems.push(...broken.map((each) => `Step ${index} ${JSON.stringify(generated)}: ${each}`));
      try {
        if (generated.do === "answerAgain") {
          // Not a step of the session: `out` no longer holds it, and the state it leaves is not kept.
          const answer = answers[generated.answerPick % Math.max(answers.length, 1)];
          if (answer) note(brokenLaws(session.state, answer, transition(session.state, answer)));
          return;
        }
        const late = session.out.findIndex(({ ticket }) => !session.state.effects.has(ticket));
        const step =
          generated.do === "answer" && generated.isLate && late >= 0
            ? { kind: "answer" as const, fails: generated.fails, effectIndex: late }
            : stepOf(session.state, generated);
        const before = session;
        session = advanceSession(session, step);
        if (session.transitions.length === before.transitions.length) return;
        const { input, made } = session.transitions.at(-1)!;
        if (input.kind === "result") answers.push(input);
        note(brokenLaws(before.state, input, made));
        const { added, removed } = made.state.effects.diff(before.state.effects);
        note(added.filter(([ticket]) => droppedTickets.has(ticket)).map(([ticket]) => `Ticket ${ticket} was listed again after its effect was dropped.`));
        for (const [ticket] of removed) droppedTickets.add(ticket);
        const again = transition(before.state, input);
        try {
          expect(again).toEqual(made);
        } catch {
          note(["Law 4: the same state and input made two different results."]);
        }
      } catch (error) {
        // A write to a frozen state, a throw from `transition`, or one of the clocks.
        note([`Law 1, 3 or 4: the step threw ${String(error)}`]);
      }
    });
    return problems;
  }

  it("hold after every step: nothing writes, every step returns, the same input makes the same result, late answers do nothing, every topic is covered and every state is valid", () => {
    fc.assert(
      fc.property(generatedDetailsExpandedByDefault, generatedSteps, (detailsExpandedByDefault, steps) => {
        expect(withoutClocksOrRandom(() => problemsOfSession(detailsExpandedByDefault, steps))).toEqual([]);
      }),
      { numRuns: 300 },
    );
  });
});

describe("the real shell, over the same generated steps", () => {
  type Held = { readonly effect: GridEffect; readonly result: EffectResult; readonly emit: (result: EffectResult) => void };

  /** Drives a shell whose effects report only when a step says so, and says each law that a step broke. */
  async function problemsOfShell(detailsExpandedByDefault: boolean, steps: readonly GeneratedStep[]): Promise<readonly string[]> {
    const problems: string[] = [];
    let source = initialSource;
    const out: Held[] = [];
    const answers: Held[] = [];
    let listening: ((result: EffectResultOf["outsideChanges"]) => void) | undefined;
    const holding = (effect: GridEffect, emit: (result: never) => void) => {
      out.push({ effect, emit: emit as Held["emit"], result: resultOf(source, effect)! });
      return () => {};
    };
    const effectRunners: EffectRunners = {
      outsideChanges(_effect, emit) {
        listening = emit;
        return () => {
          listening = undefined;
        };
      },
      fetch: holding,
    };
    const shell = createRecordedShell({ structure, detailsExpandedByDefault, effectRunners });
    shell.shell.on("error", () => {}); // A step makes a fetch fail on purpose.
    const promises: Promise<unknown>[] = [];
    const isListed = (effect: GridEffect) => {
      let found = false;
      shell.state().effects.forEach((listed) => void (found ||= listed === effect));
      return found;
    };
    const check = (when: string) => {
      try {
        problems.push(...shellMatches(shell.state(), shell.running()).map((each) => `${when}: Law 8: ${each}`));
      } catch (error) {
        problems.push(`${when}: Law 2: ${(error as Error).message}`);
      }
    };

    steps.forEach((generated, index) => {
      const when = `Step ${index} ${JSON.stringify(generated)}`;
      try {
        if (generated.do === "answerAgain") {
          const again = answers[generated.answerPick % Math.max(answers.length, 1)];
          again?.emit(again.result);
        } else {
          const step = stepOf(shell.state(), generated);
          if (step.kind === "command" && step.command.do === "refetchImmediate") promises.push(shell.shell.refetchImmediate(step.command.path));
          else if (step.kind === "command") shell.shell.dispatch(step.command);
          if (step.kind === "answer" && out.length > 0) {
            const late = out.findIndex(({ effect }) => !isListed(effect));
            const outIndex = generated.do === "answer" && generated.isLate && late >= 0 ? late : (step.effectIndex ?? 0) % out.length;
            const [held] = out.splice(outIndex, 1);
            answers.push(held);
            held.emit(step.fails ? createFailure(held.effect, new Error("the answer was made to fail")) : held.result);
          }
          if (step.kind === "rowsChanged") {
            source = withNodes(source, step.path, step.nodes);
            listening?.({ kind: "rowsChangedOutside", change: { path: step.path, changedUnder: "all" } });
          }
        }
      } catch (error) {
        problems.push(`${when}: Law 2 or 3: the shell threw ${String(error)}`);
      }
      check(when);
    });
    promises.push(shell.shell.whenIdle());
    shell.shell.dispose();
    check("After dispose");
    const areAllEnded = await Promise.race([Promise.all(promises).then(() => true), new Promise((resolve) => setImmediate(resolve, false))]);
    if (!areAllEnded) problems.push("After dispose: a promise a caller holds has not ended");
    return problems;
  }

  it("runs exactly what its state lists after every step and after dispose, ends every promise by then, and is never entered twice or told a result that was not started", async () => {
    await fc.assert(
      fc.asyncProperty(generatedDetailsExpandedByDefault, generatedSteps, async (detailsExpandedByDefault, steps) => {
        expect(await problemsOfShell(detailsExpandedByDefault, steps)).toEqual([]);
      }),
      { numRuns: 300 },
    );
  });
});

describe("law 10: the work of one change does not grow with the levels that are open", () => {
  /** A state with `customerCount` customers and their one order each, all expanded and loaded: two levels open for each customer. */
  function withEveryRowExpanded(customerCount: number): GridState {
    const source = createModelSource(customersWithOneOrder(customerCount));
    let state = createGridState(structure, true);
    let waiting = [...state.effects.diff(NO_EFFECTS).added];
    while (waiting.length > 0) {
      const [ticket, effect] = waiting.pop()!;
      const result = resultOf(source, effect);
      if (result === null) continue;
      const made = transition(state, { kind: "result", ticket, result });
      waiting = [...waiting, ...made.state.effects.diff(state.effects).added];
      state = made.state;
    }
    return state;
  }

  /** What one transition did, counted from the outside. */
  function workOf(before: GridState, made: GridTransition) {
    const { added, removed } = made.state.effects.diff(before.effects);
    const levels = new Set([...OpenLevels.paths(before.openLevels), ...OpenLevels.paths(made.state.openLevels)]);
    return {
      topicsInvalidated: countOf(made.invalidation),
      effectsStarted: added.length,
      effectsCancelled: removed.length,
      levelsWithOtherListedRows: [...levels].filter((path) => before.rowsByLevel.get(path) !== made.state.rowsByLevel.get(path)).length,
    };
  }

  function workOfCollapsingAndExpanding(customerCount: number) {
    const loaded = withEveryRowExpanded(customerCount);
    // A fetch out under the row, for collapsing to cancel: a level that has its rows asks for no outside work.
    const ordersOfC0 = LevelPath.child(customersPath, "C0", "orders");
    const open = transition(loaded, { kind: "command", command: { do: "refetchWhenShown", path: ordersOfC0 } }).state;
    const setExpanded = (state: GridState, expanded: boolean) =>
      transition(state, {
        kind: "command",
        command: { do: "setDetailsExpanded", rowId: RowId.createForEntity(customersPath, "C0"), expanded },
      });
    const collapsed = setExpanded(open, false);
    return {
      openLevels: OpenLevels.paths(open.openLevels).length,
      collapsing: workOf(open, collapsed),
      expanding: workOf(collapsed.state, setExpanded(collapsed.state, true)),
    };
  }

  it("collapses and expands a row with the same work when 10 levels are open as when 10,000 are", () => {
    const few = workOfCollapsingAndExpanding(5);
    const many = workOfCollapsingAndExpanding(5_000);
    expect([few.openLevels, many.openLevels]).toEqual([11, 10_001]);
    expect(few.collapsing.effectsCancelled).toBeGreaterThan(0);
    expect(few.expanding.effectsStarted).toBeGreaterThan(0);
    expect(many.collapsing).toEqual(few.collapsing);
    expect(many.expanding).toEqual(few.expanding);
  });
});
