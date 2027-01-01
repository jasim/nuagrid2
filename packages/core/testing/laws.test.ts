import { describe, expect, it } from "vitest";
import type { EditReport } from "../src/core/cursor";
import { DataSync } from "../src/core/data-sync";
import { OpenLevels } from "../src/core/open-levels";
import { LevelPath, RowId } from "../src/core/shared";
import {
  transition,
  type GridCommand,
  type GridInput,
  type GridState,
  type GridTransition,
} from "../src/core/transition";
import { Invalidation, topics, type Topic } from "../src/selectors";
import { customersPath, initialSource, structure } from "./customers-and-orders";
import { allTopics, brokenLaws } from "./laws";
import { advanceSession, createSession, foldSession } from "./session";

const rowA = RowId.createForEntity(customersPath, "A");
const loaded = foldSession(createSession(structure, false, initialSource), [{ kind: "answer" }, { kind: "answer" }]);
const command = (command: GridCommand): GridInput => ({ kind: "command", command });
const expandACommand: GridCommand = { do: "setDetailsExpanded", rowId: rowA, isExpanded: true };
const expandA = command(expandACommand);

describe("allTopics", () => {
  it("lists the grid, the open levels and the cursor, then each open level with its rows and their cells", () => {
    const rowB = RowId.createForEntity(customersPath, "B");
    const names = allTopics(loaded.state).map((topic) => JSON.stringify(topic));
    for (const topic of [
      topics.grid(),
      topics.openLevels(),
      topics.cursor(),
      topics.level(customersPath),
      topics.rowSequence(customersPath),
      topics.listedRows(customersPath),
    ]) {
      expect(names).toContain(JSON.stringify(topic));
    }
    for (const topic of [topics.row(rowB), topics.rowValues(rowB), topics.cell(rowB, "name")]) {
      expect(names).toContain(JSON.stringify(topic));
    }
  });

  it("lists a topic of every kind", () => {
    // A kind added to `Topic` does not compile here until it is listed, and then fails until `allTopics` lists it.
    const everyKind: Record<Topic["kind"], true> = {
      grid: true,
      openLevels: true,
      cursor: true,
      failedWrites: true,
      cellRange: true,
      selectedRows: true,
      selectedRowCount: true,
      level: true,
      rowSequence: true,
      listedRows: true,
      row: true,
      rowValues: true,
      cell: true,
    };
    expect(new Set(allTopics(loaded.state).map((topic) => topic.kind))).toEqual(new Set(Object.keys(everyKind)));
  });

  it("lists only what a grid has once it is disposed", () => {
    const disposed = advanceSession(loaded, { kind: "command", command: { do: "dispose" } });
    expect(allTopics(disposed.state)).toEqual([
      topics.grid(),
      topics.openLevels(),
      topics.cursor(),
      topics.failedWrites(),
      topics.cellRange(),
      topics.selectedRows(),
      topics.selectedRowCount(null),
    ]);
  });
});

describe("brokenLaws", () => {
  const made = transition(loaded.state, expandA);

  it("is empty for what transition makes: a command, a result nobody waits for, a refused command", () => {
    const unwaitedFor: GridInput = { kind: "result", ticket: "fetch:99", result: { kind: "rowsFetched", nodes: [] } };
    const refused = command({ do: "refetchWhenShown", path: LevelPath.child(customersPath, "Z", "orders") });
    for (const input of [expandA, unwaitedFor, refused]) {
      expect(brokenLaws(loaded.state, input, transition(loaded.state, input))).toEqual([]);
    }
  });

  it("says law 5 when a result that nobody waits for changed the state, made a notice or invalidated a topic", () => {
    const unwaitedFor: GridInput = { kind: "result", ticket: "fetch:99", result: { kind: "rowsFetched", nodes: [] } };
    expect(brokenLaws(loaded.state, unwaitedFor, made).join("\n")).toMatch(
      /Law 5: .*did not return the state it was given/,
    );
    const stateKept: GridTransition = { ...made, state: loaded.state };
    expect(brokenLaws(loaded.state, unwaitedFor, stateKept).join("\n")).toMatch(/Law 5: .*invalidated \d+ topics/);
    expect(
      brokenLaws(loaded.state, unwaitedFor, { ...stateKept, notices: [{ kind: "error" } as never] }).join("\n"),
    ).toMatch(/Law 5: .*made 1 notices/);
  });

  it("says law 6 for each topic that shows something else and that the invalidation leaves out", () => {
    const broken = brokenLaws(loaded.state, expandA, { ...made, invalidation: Invalidation.NONE });
    expect(broken).toContain(
      `Law 6: ${JSON.stringify(topics.row(rowA))} shows something else, and the invalidation does not cover it.`,
    );
    expect(broken).toContain(
      `Law 6: ${JSON.stringify(topics.openLevels())} shows something else, and the invalidation does not cover it.`,
    );
  });

  it("says law 6 of a closed level that the invalidation leaves out", () => {
    const opened = foldSession(loaded, [{ kind: "command", command: expandACommand }]);
    const [ordersOfA] = OpenLevels.detailsOf(opened.state.openLevels, rowA)!;
    const refetching = foldSession(opened, [
      { kind: "command", command: { do: "refetchWhenShown", path: customersPath } },
    ]);
    const [[ticket]] = [...refetching.state.effects.diff(opened.state.effects).added];
    const withoutA: GridInput = { kind: "result", ticket, result: { kind: "rowsFetched", nodes: [] } };
    const closed = transition(refetching.state, withoutA);
    expect(brokenLaws(refetching.state, withoutA, { ...closed, invalidation: Invalidation.NONE })).toContain(
      `Law 6: ${JSON.stringify(topics.level(ordersOfA))} shows something else, and the invalidation does not cover it.`,
    );
  });

  it("says law 7 for each rule that the state made breaks", () => {
    const withoutEffects = { ...made.state, effects: loaded.state.effects };
    expect(brokenLaws(loaded.state, expandA, { ...made, state: withoutEffects }).join("\n")).toMatch(
      /Law 7: Effect .* is called for but not listed/,
    );
  });

  it("says Focus when a result makes a dom notice that takes focus, and not when a command does", () => {
    const opened = foldSession(loaded, [{ kind: "command", command: expandACommand }]);
    const [[ticket]] = [...opened.state.effects.diff(loaded.state.effects).added];
    const answer: GridInput = { kind: "result", ticket, result: { kind: "rowsFetched", nodes: [] } };
    const answered = transition(opened.state, answer);
    expect(brokenLaws(opened.state, answer, answered)).toEqual([]);
    const takesFocus: GridTransition = {
      ...answered,
      notices: [{ kind: "dom", path: customersPath, request: { kind: "focusCursor" } }],
    };
    expect(brokenLaws(opened.state, answer, takesFocus).join("\n")).toMatch(
      /Focus: a result for ticket .* made 1 dom notices that take focus/,
    );
    const takesFocusForEditor: GridTransition = {
      ...answered,
      notices: [{ kind: "dom", path: customersPath, request: { kind: "focusCellEditor" } }],
    };
    expect(brokenLaws(opened.state, answer, takesFocusForEditor).join("\n")).toMatch(/Focus: a result/);
    const press = command({ do: "press", rowId: rowA, colId: "name", isDouble: false });
    const pressed = transition(loaded.state, press);
    expect(pressed.notices).toContainEqual({ kind: "dom", path: customersPath, request: { kind: "focusCursor" } });
    expect(brokenLaws(loaded.state, press, pressed)).toEqual([]);
  });

  it("says Events when a cursor that moved is not told of, is told of twice, or is told of though it did not move", () => {
    const press = command({ do: "press", rowId: rowA, colId: "name", isDouble: false });
    const pressed = transition(loaded.state, press);
    const told = pressed.notices.filter(({ kind }) => kind === "cursorChanged");
    expect(told).toHaveLength(1);
    for (const notices of [[], [...told, ...told]]) {
      expect(brokenLaws(loaded.state, press, { ...pressed, notices }).join("\n")).toMatch(
        /Events: the cursor went from .* to .*, and the notices say/,
      );
    }
    const again = transition(pressed.state, press);
    expect(brokenLaws(pressed.state, press, { ...again, notices: told }).join("\n")).toMatch(
      /Events: the cursor went from/,
    );
  });

  describe("of a write to a customer", () => {
    const writable = foldSession(createSession(structure, false, initialSource), [
      { kind: "answer" },
      { kind: "answer" },
      {
        kind: "command",
        command: { do: "writeCells", path: customersPath, cells: [{ rowKey: "A", colId: "name", value: "Acme" }] },
      },
    ]);
    const refused = advanceSession(writable, { kind: "answer", commitAnswer: "refused" });
    const { input: answer, made: answered } = refused.transitions.at(-1)!;
    const [{ id: writeId }] = DataSync.failedWrites(refused.state.sync);
    const cancel: GridCommand = { do: "cancelWrite", path: customersPath, writeId };
    const cancelled = transition(refused.state, command(cancel));

    it("says Writes when the host is not told how it ended, or is told twice", () => {
      expect(brokenLaws(writable.state, answer, answered)).toEqual([]);
      for (const notices of [[], [...answered.notices, ...answered.notices]]) {
        expect(brokenLaws(writable.state, answer, { ...answered, notices }).join("\n")).toMatch(
          /Writes: the host is told \[.*\], and the answer calls for \[writeFailed/,
        );
      }
    });

    it("says law 13 when it had failed and something else than its own cancel or retry ended that", () => {
      expect(brokenLaws(refused.state, command(cancel), cancelled)).toEqual([]);
      for (const other of [
        expandACommand,
        { ...cancel, writeId: writeId + 1 },
        { ...cancel, do: "retryWrite" },
      ] as const) {
        expect(brokenLaws(refused.state, command(other), cancelled).join("\n")).toMatch(
          new RegExp(`Law 13: write ${writeId} had failed`),
        );
      }
    });
  });

  it("says Level end when a level that closed takes its write with it, or leaves its list", () => {
    const orders = LevelPath.child(customersPath, "A", "orders");
    const opened = foldSession(loaded, [
      { kind: "command", command: expandACommand },
      { kind: "answer" },
      {
        kind: "command",
        command: { do: "writeCells", path: orders, cells: [{ rowKey: "7", colId: "total", value: 5 }] },
      },
      { kind: "answer", commitAnswer: "refused" },
    ]);
    const closed = foldSession(opened, [{ kind: "rowsChanged", path: customersPath, nodes: [] }, { kind: "answer" }]);
    const { input, made: closing } = closed.transitions.at(-1)!;
    const before = foldSession(opened, [{ kind: "rowsChanged", path: customersPath, nodes: [] }]).state;
    expect(OpenLevels.isOpen(closed.state.openLevels, orders)).toBe(false);
    expect(brokenLaws(before, input, closing)).toEqual([]);
    const [{ id }] = DataSync.failedWrites(before.sync);
    const replaceSync = (sync: DataSync): GridTransition => ({ ...closing, state: { ...closing.state, sync } });
    expect(
      brokenLaws(before, input, replaceSync(DataSync.cancelWrite(closing.state.sync, orders, id).sync)).join("\n"),
    ).toMatch(/Level end: write .* went with it/);
    expect(brokenLaws(before, input, replaceSync(DataSync.open(closing.state.sync, orders).sync)).join("\n")).toMatch(
      /Level end: data sync still holds/,
    );
  });

  describe("of an edit of a customer's name", () => {
    const nameOf = (rowKey: string) => ({ rowId: RowId.createForEntity(customersPath, rowKey), colId: "name" });
    const typing = (report: EditReport) =>
      foldSession(loaded, [
        { kind: "command", command: { do: "openEdit", at: nameOf("A"), start: { kind: "enter" } } },
        { kind: "command", command: { do: "reportEditValue", editId: 1, report } },
      ]).state;
    const typed = typing({ kind: "value", value: "Acme" });
    const press = command({ do: "press", ...nameOf("B"), isDouble: false });
    const brokenBy = (state: GridState, input: GridInput, made: GridTransition) =>
      brokenLaws(state, input, made).filter((each) => /^(Edit|Parse):/.test(each));

    it("says Edit when what was typed is not written", () => {
      const pressed = transition(typed, press);
      expect(brokenLaws(typed, press, pressed)).toEqual([]);
      const withoutWrite = { ...pressed, state: { ...pressed.state, sync: typed.sync } };
      expect(brokenBy(typed, press, withoutWrite)).toEqual([
        'Edit: edit 1 ended, and "Acme", typed in it, is not written.',
      ]);
      const cancel = command({ do: "cancelEdit", editId: 1 });
      expect(brokenLaws(typed, cancel, transition(typed, cancel))).toEqual([]);
      const cancelledButWritten = {
        ...pressed,
        state: { ...pressed.state, cursor: transition(typed, cancel).state.cursor },
      };
      expect(brokenBy(typed, cancel, cancelledButWritten)).toEqual([
        "Edit: edit 1 ended with nothing to save, and its cell has another write.",
      ]);
    });

    it("says Edit when an edit stays open that was to end, or ends when nothing was to end it", () => {
      expect(brokenBy(typed, press, { ...transition(typed, press), state: typed })).toEqual([
        "Edit: edit 1 is open still, and the command was to end it.",
      ]);
      const ended = transition(typed, command({ do: "commitEdit", editId: 1 }));
      expect(brokenBy(typed, expandA, ended)).toEqual(["Edit: edit 1 ended, and nothing was to end it."]);
    });

    it("says Parse when text that cannot be parsed is let go, or is said to be there when it is not", () => {
      const unparsed = typing({ kind: "unparsed" });
      const refused = transition(unparsed, press);
      expect(brokenLaws(unparsed, press, refused)).toEqual([]);
      expect(brokenBy(unparsed, press, transition(typing({ kind: "nothing" }), press))).toEqual([
        "Parse: edit 1 held text that cannot be parsed, and the command was let through.",
      ]);
      expect(brokenBy(typed, press, { ...refused, state: typed })).toEqual([
        "Parse: a command is refused for text that cannot be parsed, and no editor holds any.",
      ]);
    });
  });

  it("says that a refused command did not return the state it was given", () => {
    const refused = command({ do: "refetchWhenShown", path: LevelPath.child(customersPath, "Z", "orders") });
    const changed: GridTransition = { ...transition(loaded.state, refused), state: made.state };
    expect(brokenLaws(loaded.state, refused, changed).join("\n")).toMatch(
      /refused as noSuchLevel did not return the state it was given/,
    );
  });
});
