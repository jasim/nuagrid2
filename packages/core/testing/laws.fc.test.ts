import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { NO_EFFECTS, type EffectResult, type EffectResultOf, type GridEffect, type Ticket } from "../src/core/effects";
import { Cursor } from "../src/core/cursor";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import { LevelPath, RowId, type ColId, type CommitResult, type RowKey, type RowNode } from "../src/core/shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridInput,
  type GridState,
  type GridTransition,
} from "../src/core/transition";
import { select, topics } from "../src/selectors";
import type { EffectRunners, RuntimeShell } from "../src/shell/runtime-shell";
import {
  customersPath,
  createCustomersWithOneOrder,
  generatedDetailsExpandedByDefault,
  generatedSteps,
  generatedStepsOnPages,
  initialSource,
  stepOf,
  structure,
  type GeneratedStep,
} from "./customers-and-orders";
import { brokenCellEditability, brokenLaws, countOf } from "./laws";
import {
  answerEffect,
  createModelSource,
  matchingNodes,
  nodesAt,
  resultOf,
  putNodes,
  type ModelSource,
} from "./model-source";
import { createRecordedShell, shellMismatches } from "./recorded-shell";
import { advanceSession, createSession, type Session } from "./session";
import { READ_ONLY } from "./source-abilities";
import { brokenRules } from "./valid";

/** Runs `run` with the clock and the random source replaced by functions that throw. */
function forbidClocksAndRandomIn<Result>(run: () => Result): Result {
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
  function problemsOfSession(areDetailsExpandedByDefault: boolean, steps: readonly GeneratedStep[]): readonly string[] {
    const problems: string[] = brokenRules(
      createSession(structure, areDetailsExpandedByDefault, initialSource).state,
    ).map((rule) => `Law 7: ${rule}`);
    let session = createSession(structure, areDetailsExpandedByDefault, initialSource);
    let lastLiveState = session.state;
    const answers: GridInput[] = [];
    // A ticket names one piece of work: once its effect is dropped, no later effect has it, or a late
    // answer to the old work would be taken for an answer to the new.
    const droppedTickets = new Set<string>();

    steps.forEach((generated, index) => {
      const note = (broken: readonly string[]) =>
        problems.push(...broken.map((each) => `Step ${index} ${JSON.stringify(generated)}: ${each}`));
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
            ? {
                kind: "answer" as const,
                isFailure: generated.isFailure,
                effectIndex: late,
                commitAnswer: generated.commitAnswer,
              }
            : stepOf(session.state, generated);
        const before = session;
        session = advanceSession(session, step);
        if (session.state.life === "live") lastLiveState = session.state;
        if (session.transitions.length === before.transitions.length) return;
        const { input, made } = session.transitions.at(-1)!;
        if (input.kind === "result") answers.push(input);
        note(brokenLaws(before.state, input, made));
        const { added, removed } = made.state.effects.diff(before.state.effects);
        note(
          added
            .filter(([ticket]) => droppedTickets.has(ticket))
            .map(([ticket]) => `Ticket ${ticket} was listed again after its effect was dropped.`),
        );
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
    // Once, for the last state in which the grid takes commands: it asks about every cell.
    problems.push(...brokenCellEditability(lastLiveState));
    return problems;
  }

  // It selects every topic before and after every step, which takes over a minute.
  it("hold after every step: nothing writes, every step returns, the same input makes the same result, late answers do nothing, every topic is covered, every state is valid, and a cell says rightly whether it can be edited", () => {
    fc.assert(
      fc.property(generatedDetailsExpandedByDefault, generatedSteps, (areDetailsExpandedByDefault, steps) => {
        expect(forbidClocksAndRandomIn(() => problemsOfSession(areDetailsExpandedByDefault, steps))).toEqual([]);
      }),
      { numRuns: 300 },
    );
  }, 240_000);

  it("hold while the pages of one level are turned, sorted and filtered, with the cursor on its rows and its new rows", () => {
    const counts = { turnsBack: 0, movesOffNewRow: 0 };
    fc.assert(
      fc.property(generatedStepsOnPages, (steps) => {
        let session = createSession(structure, false, initialSource);
        steps.forEach((generated, index) => {
          if (generated.do === "answerAgain") return;
          const before = session;
          session = advanceSession(session, stepOf(session.state, generated));
          if (session.transitions.length === before.transitions.length) return;
          const { input, made } = session.transitions.at(-1)!;
          expect(brokenLaws(before.state, input, made), `Step ${index} ${JSON.stringify(generated)}`).toEqual([]);

          if (input.kind !== "result" || input.result.kind !== "rowsFetched") return;
          const rowsBefore = before.state.rowsByLevel.get(customersPath)!;
          const rowsAfter = made.state.rowsByLevel.get(customersPath)!;
          const [pageBefore, pageAfter] = [ListedRows.page(rowsBefore), ListedRows.page(rowsAfter)];
          if (pageBefore && pageAfter && pageAfter.number < pageBefore.number) counts.turnsBack++;
          const from = Cursor.locationOf(before.state.cursor);
          const isOnNewRow = from.at !== "none" && ListedRows.byId(rowsBefore, from.rowId)?.kind === "draft";
          if (isOnNewRow && !Cursor.locationEquals(from, Cursor.locationOf(made.state.cursor))) counts.movesOffNewRow++;
        });
      }),
      { numRuns: 1000 },
    );
    expect(counts.turnsBack).toBeGreaterThan(20);
    expect(counts.movesOffNewRow).toBeGreaterThan(20);
  });
});

describe("the user's writes, against the table of the data source", () => {
  /** Checks a session as it goes, by the table and by what the source has answered, and counts what it could check. */
  function createJudge() {
    /** The rows the source said it added or removed, until rows that were read after that come. */
    const confirmedRows = new Map<
      string,
      { readonly path: LevelPath; readonly rowKey: RowKey; readonly isThere: boolean; readonly step: number }
    >();
    /** The values the source said it saved, until rows that were read after the save come. */
    const confirmed = new Map<
      string,
      {
        readonly path: LevelPath;
        readonly rowKey: RowKey;
        readonly colId: ColId;
        readonly value: unknown;
        readonly step: number;
      }
    >();
    const startedAt = new Map<Ticket, number>();
    const counts = { saves: 0, rowsAddedOrRemoved: 0, levelsCompared: 0 };

    function confirm(before: GridState, input: GridInput, step: number): void {
      const effect = input.kind === "result" ? before.effects.get(input.ticket) : undefined;
      if (input.kind !== "result" || !effect) return;
      if (effect.kind === "fetch") {
        for (const each of [confirmed, confirmedRows])
          for (const [name, { path, step: savedAt }] of each)
            if (path === effect.path && savedAt <= startedAt.get(input.ticket)!) each.delete(name);
      }
      if (effect.kind !== "commit" || input.result.kind !== "commitAnswered") return;
      input.result.results.forEach((result, index) => {
        const operation = effect.operations[index]!;
        if (result.kind !== "saved") return;
        if (operation.kind !== "set") {
          counts.rowsAddedOrRemoved++;
          const rowKey = operation.kind === "insert" ? result.value!.node!.rowKey : operation.rowKey;
          const row = { path: effect.path, rowKey, isThere: operation.kind === "insert", step };
          confirmedRows.set(JSON.stringify([effect.path, rowKey]), row);
          return;
        }
        counts.saves++;
        for (const [colId, value] of Object.entries(result.value!.values!)) {
          confirmed.set(JSON.stringify([effect.path, operation.rowKey, colId]), {
            path: effect.path,
            rowKey: operation.rowKey,
            colId,
            value,
            step,
          });
        }
      });
    }

    function problemsAfter(before: Session, after: Session, step: number): readonly string[] {
      const { state, source } = after;
      const problems: string[] = [];
      if (after.transitions.length > before.transitions.length)
        confirm(before.state, after.transitions.at(-1)!.input, step);
      for (const [ticket] of state.effects.diff(before.state.effects).added) startedAt.set(ticket, step);

      for (const [name, { path, rowKey, colId, value }] of confirmed) {
        const rows = state.rowsByLevel.get(path);
        if (!rows) confirmed.delete(name); // It closed, and starts afresh if it opens again.
        const rowId = RowId.createForEntity(path, rowKey);
        const row = rows && ListedRows.byId(rows, rowId);
        if (!row || ListedRows.pendingCellAt(rows, rowId, colId)) continue;
        if (row.values[colId] !== value)
          problems.push(`${name} was saved as ${String(value)} and went back to ${String(row.values[colId])}.`);
      }

      for (const [name, { path, rowKey, isThere }] of confirmedRows) {
        const rows = state.rowsByLevel.get(path);
        if (!rows) confirmedRows.delete(name);
        else if (!ListedRows.isLoaded(rows)) continue;
        // A new row is on the last page alone.
        else if (isThere && ListedRows.page(rows)?.isLast === false) continue;
        else if ((ListedRows.byKey(rows, rowKey) !== undefined) !== isThere)
          problems.push(`Row ${name} was ${isThere ? "added and is not listed" : "removed and is listed"}.`);
      }

      // Nothing is out and nothing failed: a level that is shown and ready has the rows of the table.
      let isRequestOut = false;
      state.effects.forEach((effect) => void (isRequestOut ||= effect.kind !== "outsideChanges"));
      if (isRequestOut || select(state, topics.grid()).hasUnfinishedWrites) return problems;
      for (const path of OpenLevels.paths(state.openLevels)) {
        const isShown = OpenLevels.isShown(state.openLevels, path, {
          areDetailsShownUnder: (rowId) =>
            (select(state, topics.row(rowId))?.isDetailsExpanded ?? false) &&
            ListedRows.positionOf(state.rowsByLevel.get(RowId.levelPath(rowId))!, rowId) >= 0,
        });
        if (!isShown || select(state, topics.level(path))!.status !== "ready") continue;
        const rows = ListedRows.listEveryLoadedRow(state.rowsByLevel.get(path)!);
        // A row saved or removed on a page moves no row to or from the next one until the page is fetched again.
        if (ListedRows.page(rows) !== null) continue;
        // The table does not have the rows that are not saved, nor the one that is listed only for the cursor. That a collapsed row hides those under it is `brokenRules`' to say.
        const listed = ListedRows.between(rows, 0, ListedRows.count(rows)).flatMap(({ id, kind, values }) =>
          kind === "draft" || RowId.rowKey(id) === ListedRows.rowKeyListedForCursor(rows)
            ? []
            : [[RowId.rowKey(id), values]],
        );
        const held = nodesAt(source, path);
        const inTable =
          held === "fails"
            ? held
            : matchingNodes(held, OpenLevels.queryOf(state.openLevels, path)).map(({ rowKey, values }) => [
                rowKey,
                values,
              ]);
        counts.levelsCompared++;
        if (JSON.stringify(listed) !== JSON.stringify(inTable))
          problems.push(`Level ${path} lists ${JSON.stringify(listed)}, and the table has ${JSON.stringify(inTable)}.`);
      }
      return problems;
    }
    return { problemsAfter, counts };
  }

  it("never go back once they are saved, whatever fetch arrives, and leave the rows of the table when all is answered and none failed", () => {
    const total = { saves: 0, rowsAddedOrRemoved: 0, levelsCompared: 0 };
    fc.assert(
      fc.property(generatedDetailsExpandedByDefault, generatedSteps, (areDetailsExpandedByDefault, steps) => {
        const judge = createJudge();
        let session = createSession(structure, areDetailsExpandedByDefault, initialSource);
        steps.forEach((generated, index) => {
          if (generated.do === "answerAgain") return;
          const before = session;
          session = advanceSession(session, stepOf(session.state, generated));
          expect(judge.problemsAfter(before, session, index), `Step ${index} ${JSON.stringify(generated)}`).toEqual([]);
        });
        total.saves += judge.counts.saves;
        total.rowsAddedOrRemoved += judge.counts.rowsAddedOrRemoved;
        total.levelsCompared += judge.counts.levelsCompared;
      }),
      { numRuns: 300 },
    );
    expect(total.saves).toBeGreaterThan(300);
    expect(total.rowsAddedOrRemoved).toBeGreaterThan(300);
    expect(total.levelsCompared).toBeGreaterThan(300);
  });
});

describe("the real shell, over the same generated steps", () => {
  /** Sends `command` as a host does, by the method that is for it where there is one, and gives the promise if that is awaited. */
  function sendByMethod(shell: RuntimeShell, command: GridCommand): Promise<unknown> | undefined {
    switch (command.do) {
      case "refetchImmediate":
        return shell.refetchImmediate(command.path);
      case "setQuery":
        return shell.setQuery(command.path, command.query);
      case "setPage":
        return shell.setPage(command.path, command.page);
      case "focusRow":
        return shell.focusRow(command.rowId);
      case "cancelFocusRow":
        return void shell.cancelFocusRow();
      case "refetchWhenShown":
        return void shell.refetchWhenShown(command.path);
      case "writeCells":
        return void shell.writeCells(command.path, command.cells);
      case "addDraft":
        return void shell.addDraft(command.path, command.values);
      case "submitDraft":
        return shell.submitDraft(command.path, command.rowKey);
      case "removeRows":
        return shell.removeRows(command.path, command.rowKeys);
      case "retryWrite":
        return void shell.retryWrite(command.path, command.writeId);
      case "cancelWrite":
        return void shell.cancelWrite(command.path, command.writeId);
      case "openEdit":
        return void shell.openEdit(command.start, command.at);
      case "reportEditValue":
        return void shell.reportEditValue(command.editId, command.report);
      case "commitEdit":
        return void shell.commitEdit(command.editId, command.value, command.then);
      case "cancelEdit":
        return void shell.cancelEdit(command.editId);
      default:
        return void shell.dispatch(command);
    }
  }

  type Held = {
    readonly effect: GridEffect;
    readonly result: EffectResult;
    readonly emit: (result: EffectResult) => void;
  };

  /** Drives a shell whose effects report only when a step says so, and says each law that a step broke. */
  async function problemsOfShell(
    areDetailsExpandedByDefault: boolean,
    steps: readonly GeneratedStep[],
  ): Promise<readonly string[]> {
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
      commit: holding,
    };
    const shell = createRecordedShell({
      structure,
      areDetailsExpandedByDefault,
      abilities: initialSource.abilities,
      effectRunners,
    });
    shell.shell.on("error", () => {}); // A step makes a fetch fail on purpose.
    const promises: Promise<unknown>[] = [];
    const isListed = (effect: GridEffect) => {
      let isFound = false;
      shell.state().effects.forEach((listed) => void (isFound ||= listed === effect));
      return isFound;
    };
    const check = (when: string) => {
      try {
        problems.push(...shellMismatches(shell.state(), shell.running()).map((each) => `${when}: Law 8: ${each}`));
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
          if (step.kind === "command") {
            const sentBefore = shell.commands().length;
            const promise = sendByMethod(shell.shell, step.command);
            if (promise) promises.push(promise);
            const sent = JSON.stringify(shell.commands().slice(sentBefore));
            if (sent !== JSON.stringify([step.command])) problems.push(`${when}: Law 9: the grid was given ${sent}`);
          }
          if (step.kind === "answer" && out.length > 0) {
            const late = out.findIndex(({ effect }) => !isListed(effect));
            const outIndex =
              generated.do === "answer" && generated.isLate && late >= 0 ? late : (step.effectIndex ?? 0) % out.length;
            const [held] = out.splice(outIndex, 1);
            const arrival = answerEffect(source, held.effect, held.result, step);
            ({ source } = arrival);
            answers.push({ ...held, result: arrival.result });
            held.emit(arrival.result);
          }
          if (step.kind === "rowsChanged") {
            source = putNodes(source, step.path, step.nodes);
            listening?.({ kind: "rowsChangedOutside", change: { path: step.path, changedUnderRowKeys: "all" } });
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
    const areAllEnded = await Promise.race([
      Promise.all(promises).then(() => true),
      new Promise((resolve) => setImmediate(resolve, false)),
    ]);
    if (!areAllEnded) problems.push("After dispose: a promise a caller holds has not ended");
    return problems;
  }

  it("runs exactly what its state lists after every step and after dispose, ends every promise by then, and is never entered twice or told a result that was not started", async () => {
    await fc.assert(
      fc.asyncProperty(
        generatedDetailsExpandedByDefault,
        generatedSteps,
        async (areDetailsExpandedByDefault, steps) => {
          expect(await problemsOfShell(areDetailsExpandedByDefault, steps)).toEqual([]);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("law 10: the work of one change does not grow with the levels that are open", () => {
  /** A state with `customerCount` customers and their one order each, all expanded and loaded: two levels open for each customer. */
  function createExpandedState(customerCount: number, abilities = READ_ONLY): GridState {
    return loadAll(
      createModelSource(createCustomersWithOneOrder(customerCount)),
      createGridState(structure, true, abilities),
    );
  }

  /** `state` once everything it asks `source` for has come. */
  function loadAll(source: ModelSource, state: GridState): GridState {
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
      invalidatedTopicCount: countOf(made.invalidation),
      startedEffectCount: added.length,
      cancelledEffectCount: removed.length,
      levelCountWithOtherListedRows: [...levels].filter(
        (path) => before.rowsByLevel.get(path) !== made.state.rowsByLevel.get(path),
      ).length,
    };
  }

  function workOfCollapsingAndExpanding(customerCount: number) {
    const loaded = createExpandedState(customerCount);
    const ordersOfC0 = LevelPath.child(customersPath, "C0", "orders");
    const setExpanded = (state: GridState, isExpanded: boolean) =>
      transition(state, {
        kind: "command",
        command: { do: "setDetailsExpanded", rowId: RowId.createForEntity(customersPath, "C0"), isExpanded },
      });
    const collapsed = setExpanded(loaded, false);
    // Stale while it is hidden, so that expanding has a fetch to send: a level that has its rows asks for none.
    const stale = transition(collapsed.state, {
      kind: "command",
      command: { do: "refetchWhenShown", path: ordersOfC0 },
    }).state;
    return {
      openLevelCount: OpenLevels.paths(loaded.openLevels).length,
      collapsing: workOf(loaded, collapsed),
      expanding: workOf(stale, setExpanded(stale, true)),
    };
  }

  it("collapses and expands a row with the same work when 10 levels are open as when 10,000 are", () => {
    const few = workOfCollapsingAndExpanding(5);
    const many = workOfCollapsingAndExpanding(5_000);
    expect([few.openLevelCount, many.openLevelCount]).toEqual([11, 10_001]);
    expect(few.collapsing.invalidatedTopicCount).toBeGreaterThan(0);
    expect(few.expanding.startedEffectCount).toBe(1);
    expect(many.collapsing).toEqual(few.collapsing);
    expect(many.expanding).toEqual(few.expanding);
  });

  /** What each step of a cell's writes does: a write that is refused, retried, and saved, and another that is refused and cancelled. */
  function workOfWriting(loaded: GridState, path: LevelPath, rowKey: RowKey, colId: ColId) {
    let state = loaded;
    const step = (input: GridInput) => {
      const before = state;
      const made = transition(before, input);
      expect(made.reply.ok).toBe(true);
      ({ state } = made);
      return { ...workOf(before, made), noticeCount: made.notices.length };
    };
    const command = (named: GridCommand) => step({ kind: "command", command: named });
    const answer = (result: CommitResult) => {
      let ticket: Ticket | undefined;
      state.effects.forEach((effect, each) => void (effect.kind === "commit" && (ticket = each)));
      return step({ kind: "result", ticket: ticket!, result: { kind: "commitAnswered", results: [result] } });
    };
    const write = (value: unknown) => command({ do: "writeCells", path, cells: [{ rowKey, colId, value }] });
    const act = (what: "retryWrite" | "cancelWrite") =>
      command({ do: what, path, writeId: select(state, topics.failedWrites())[0]!.writeId });
    const refused: CommitResult = { kind: "refused", reason: "too low" };
    return [
      write(1),
      answer(refused),
      act("retryWrite"),
      answer({ kind: "saved" }),
      write(2),
      answer(refused),
      act("cancelWrite"),
    ];
  }

  it("writes a cell, saves, retries and cancels with the same work when 11 levels are open as when 10,001 are", () => {
    const [few, many] = [5, 5_000].map((customerCount) =>
      workOfWriting(
        createExpandedState(customerCount, { writableLevelNames: ["customers"] }),
        customersPath,
        "C0",
        "name",
      ),
    );
    expect(
      few!.every(
        ({ invalidatedTopicCount, levelCountWithOtherListedRows }) =>
          invalidatedTopicCount > 0 && levelCountWithOtherListedRows === 1,
      ),
    ).toBe(true);
    expect(many).toEqual(few);
  });

  it("writes a cell, saves, retries and cancels with the same work, and reads as few rows, in a level of 100 rows as in one of 100,000", () => {
    const customersOnly = {
      rootLevelName: "customers",
      levels: { customers: { columns: [{ id: "name" }], childLevels: [] } },
    };
    const [few, many] = [100, 100_000].map((rowCount) => {
      let rowReadCount = 0;
      const nodes = Array.from({ length: rowCount }, (_, index): RowNode => {
        const values = { name: `Customer ${index}` };
        return {
          rowKey: `C${index}`,
          levelName: "customers",
          get values() {
            rowReadCount++;
            return values;
          },
        };
      });
      const loaded = loadAll(
        createModelSource(nodes),
        createGridState(customersOnly, false, { writableLevelNames: ["customers"] }),
      );
      rowReadCount = 0;
      return { steps: workOfWriting(loaded, customersPath, "C50", "name"), rowReadCount };
    });
    expect(few!.rowReadCount).toBeGreaterThan(0);
    expect(few!.rowReadCount).toBeLessThan(100);
    expect(many).toEqual(few);
  });
});
