import { describe, expect, it, vi } from "vitest";
import {
  createDetailsExpansion,
  makeEntityRowId,
  rootPath,
  type DisplayedRows,
  type DisplayedRowSequence,
  type LevelRow,
  type RowId,
} from "../core/shared";
import {
  Invalidation,
  topics,
  type SelectableLevel,
  type SelectableState,
} from "../selectors";
import { createRuntimeShell, type DisposeCommand, type TransitionFn } from "./runtime";

const root = rootPath("orders");
const r1 = makeEntityRowId(root, "r1");
const r2 = makeEntityRowId(root, "r2");

type TestCommand =
  | { readonly do: "setCell"; readonly row: RowId; readonly col: string; readonly value: unknown }
  | { readonly do: "noop" }
  | { readonly do: "crash" }
  | DisposeCommand;

type TestReply = { readonly ok: boolean };

function makeRow(
  id: RowId,
  rowKey: string,
  columns: Record<string, unknown>,
): LevelRow {
  return {
    kind: "record",
    id,
    selectable: true,
    columns,
    source: { rowKey, levelName: "orders", columns },
  };
}

function makeInitialState(): SelectableState {
  const row1 = makeRow(r1, "r1", { name: "Alpha", amount: 10 });
  const row2 = makeRow(r2, "r2", { name: "Beta", amount: 20 });
  const displayed: DisplayedRows = {
    rows: [row1, row2],
    rowIndexById: new Map([
      [r1, 0],
      [r2, 1],
    ]),
  };
  const sequence: DisplayedRowSequence = {
    rows: [
      { id: r1, renderKey: r1, kind: "record" },
      { id: r2, renderKey: r2, kind: "record" },
    ],
  };
  const level1: SelectableLevel = {
    status: "ready",
    error: undefined,
    abilities: null,
    query: null,
    shownSort: undefined,
    totalCount: 2,
    updating: false,
    epoch: 1,
    displayed,
    sequence,
    colIndexById: new Map([
      ["name", 0],
      ["amount", 1],
    ]),
    rowSelection: new Set(),
    cellRange: null,
    childLevels: [],
    detailsByRow: new Map(),
  };

  return {
    life: "live",
    rootLevel: 1,
    hasUnsavedWork: false,
    levelsRevision: 1,
    cursor: { at: "none" },
    detailsExpansion: createDetailsExpansion("none"),
    levels: new Map([[1, level1]]),
  };
}

const transition: TransitionFn<SelectableState, TestCommand, TestReply> = (
  state,
  input,
) => {
  const { command } = input;
  if (state.life === "disposed") {
    return { state, topics: Invalidation.none, reply: { ok: false } };
  }
  if (command.do === "dispose") {
    const ended: SelectableState = { ...state, life: "disposed", levels: new Map() };
    return { state: ended, topics: Invalidation.of(topics.grid()), reply: { ok: true } };
  }
  if (command.do === "crash") {
    throw new Error("boom");
  }
  if (command.do === "noop") {
    return { state, topics: Invalidation.none, reply: { ok: true } };
  }

  const level1 = state.levels.get(1)!;
  const idx = level1.displayed.rowIndexById.get(command.row);
  if (idx === undefined) {
    return { state, topics: Invalidation.none, reply: { ok: false } };
  }

  const oldRow = level1.displayed.rows[idx]!;
  const newColumns = { ...oldRow.columns, [command.col]: command.value };
  const rowKey = oldRow.kind === "record" ? oldRow.source.rowKey : "unknown";
  const newRow = makeRow(command.row, rowKey, newColumns);
  const nextRows = [...level1.displayed.rows];
  nextRows[idx] = newRow;

  const nextLevel: SelectableLevel = {
    ...level1,
    displayed: {
      rows: nextRows,
      rowIndexById: level1.displayed.rowIndexById,
    },
  };

  const nextState: SelectableState = {
    ...state,
    levels: new Map([[1, nextLevel]]),
  };

  const invalidated = Invalidation.of(
    topics.rows(1),
    topics.row(1, command.row),
    topics.rowData(1, command.row),
    topics.cell(1, command.row, command.col),
  );

  return { state: nextState, topics: invalidated, reply: { ok: true } };
};

describe("createRuntimeShell", () => {
  it("wakes only subscribed topics whose view changed and preserves snapshot identity", () => {
    const runtime = createRuntimeShell({
      initialState: makeInitialState(),
      transition,
    });

    const cellR1Name = topics.cell(1, r1, "name");
    const cellR2Name = topics.cell(1, r2, "name");
    const snapR2Before = runtime.getSnapshot(cellR2Name);

    const onR1Name = vi.fn();
    const onR2Name = vi.fn();
    runtime.subscribe(cellR1Name, onR1Name);
    runtime.subscribe(cellR2Name, onR2Name);

    const reply = runtime.dispatch({
      do: "setCell",
      row: r1,
      col: "name",
      value: "Alpha-2",
    });
    expect(reply).toEqual({ ok: true });
    expect(onR1Name).toHaveBeenCalledTimes(1);
    expect(onR2Name).not.toHaveBeenCalled();
    expect(runtime.getSnapshot(cellR1Name)?.value).toBe("Alpha-2");
    expect(runtime.getSnapshot(cellR2Name)).toBe(snapR2Before);
  });

  it("defers deliveries inside batch() and wakes every changed topic once", () => {
    const runtime = createRuntimeShell({
      initialState: makeInitialState(),
      transition,
    });

    const cellR1Name = topics.cell(1, r1, "name");
    const cellR2Name = topics.cell(1, r2, "name");
    const onR1Name = vi.fn();
    const onR2Name = vi.fn();
    runtime.subscribe(cellR1Name, onR1Name);
    runtime.subscribe(cellR2Name, onR2Name);

    runtime.batch(() => {
      runtime.dispatch({ do: "setCell", row: r1, col: "name", value: "v1" });
      runtime.dispatch({ do: "setCell", row: r1, col: "name", value: "v2" });
      runtime.dispatch({ do: "setCell", row: r2, col: "name", value: "v3" });
      expect(onR1Name).not.toHaveBeenCalled();
      expect(onR2Name).not.toHaveBeenCalled();
    });

    expect(onR1Name).toHaveBeenCalledTimes(1);
    expect(onR2Name).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot(cellR1Name)?.value).toBe("v2");
    expect(runtime.getSnapshot(cellR2Name)?.value).toBe("v3");
  });

  it("allows re-entrant dispatch from a listener and delivers in order", () => {
    const runtime = createRuntimeShell({
      initialState: makeInitialState(),
      transition,
    });

    const cellR1Name = topics.cell(1, r1, "name");
    const cellR2Name = topics.cell(1, r2, "name");
    const events: string[] = [];

    runtime.subscribe(cellR1Name, () => {
      events.push(`r1:${String(runtime.getSnapshot(cellR1Name)?.value)}`);
      const reply = runtime.dispatch({
        do: "setCell",
        row: r2,
        col: "name",
        value: "Synced",
      });
      expect(reply).toEqual({ ok: true });
    });

    runtime.subscribe(cellR2Name, () => {
      events.push(`r2:${String(runtime.getSnapshot(cellR2Name)?.value)}`);
    });

    runtime.dispatch({ do: "setCell", row: r1, col: "name", value: "Updated" });
    expect(events).toEqual(["r1:Updated", "r2:Synced"]);
  });

  it("throws on re-entrant dispatch inside transition", () => {
    let runtime!: ReturnType<
      typeof createRuntimeShell<SelectableState, TestCommand, TestReply>
    >;
    runtime = createRuntimeShell({
      initialState: makeInitialState(),
      transition: (state, input) => {
        if (input.command.do === "noop") {
          runtime.dispatch({ do: "noop" });
        }
        return transition(state, input);
      },
    });

    expect(() => runtime.dispatch({ do: "noop" })).toThrow(
      /Re-entrant dispatch inside transition/,
    );
  });

  it("enters faulted state when transition throws, wakes grid topic with life: faulted, and blocks further dispatch", () => {
    const onFault = vi.fn();
    const runtime = createRuntimeShell({
      initialState: makeInitialState(),
      transition,
      onFault,
    });

    const gridTopic = topics.grid();
    const onGrid = vi.fn();
    runtime.subscribe(gridTopic, onGrid);

    expect(() => runtime.dispatch({ do: "crash" })).toThrow("boom");
    expect(onFault).toHaveBeenCalledTimes(1);
    expect(onGrid).toHaveBeenCalledTimes(1);
    expect(runtime.read(gridTopic)).toEqual({
      life: "faulted",
      rootLevel: 1,
      hasUnsavedWork: false,
    });
    expect(runtime.getSnapshot(gridTopic)).toEqual({
      life: "faulted",
      rootLevel: 1,
      hasUnsavedWork: false,
    });
    expect(() => runtime.dispatch({ do: "noop" })).toThrow(/faulted/i);
  });

  it("evicts unused snapshots after delivery and clears listeners on dispose()", () => {
    const onDispose = vi.fn();
    const runtime = createRuntimeShell({
      initialState: makeInitialState(),
      transition,
      onDispose,
    });

    const cellR1Name = topics.cell(1, r1, "name");
    const cellR2Name = topics.cell(1, r2, "name");
    // Read without subscribing (simulates an abandoned React render).
    const abandonedSnap = runtime.getSnapshot(cellR2Name);
    expect(abandonedSnap?.value).toBe("Beta");

    const onR1 = vi.fn();
    runtime.subscribe(cellR1Name, onR1);

    runtime.dispatch({ do: "setCell", row: r1, col: "name", value: "Next" });
    expect(onR1).toHaveBeenCalledTimes(1);

    // Unused snapshot for r2 was evicted, so next getSnapshot computes a fresh object.
    expect(runtime.getSnapshot(cellR2Name)).not.toBe(abandonedSnap);

    runtime.dispose();
    expect(onDispose).toHaveBeenCalledTimes(1);

    // Subscribing after dispose is a no-op and does not wake on dispatch.
    const lateListener = vi.fn();
    runtime.subscribe(cellR1Name, lateListener);
    runtime.dispatch({ do: "setCell", row: r1, col: "name", value: "After" });
    expect(onR1).toHaveBeenCalledTimes(1);
    expect(lateListener).not.toHaveBeenCalled();
  });

  it("disposes once, whether by command or by method, and wakes what draws the grid", () => {
    const onDispose = vi.fn();
    const runtime = createRuntimeShell({ initialState: makeInitialState(), transition, onDispose });
    const onGrid = vi.fn();
    runtime.subscribe(topics.grid(), onGrid);

    expect(runtime.dispatch({ do: "dispose" })).toEqual({ ok: true });
    runtime.dispose();
    expect(runtime.dispatch({ do: "dispose" })).toEqual({ ok: false });
    expect(onDispose).toHaveBeenCalledTimes(1);
    expect(onGrid).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot(topics.grid()).life).toBe("disposed");
  });

  it("disposes after a fault, and then refuses commands instead of throwing", () => {
    const onDispose = vi.fn();
    const runtime = createRuntimeShell({ initialState: makeInitialState(), transition, onDispose });
    expect(() => runtime.dispatch({ do: "crash" })).toThrow("boom");

    runtime.dispose();
    runtime.dispose();
    expect(onDispose).toHaveBeenCalledTimes(1);
    expect(runtime.read(topics.grid()).life).toBe("disposed");
    expect(runtime.dispatch({ do: "noop" })).toEqual({ ok: false });
  });
});
