import { describe, expect, it } from "vitest";
import { isTopicCovered } from "../../testing/covers";
import { READ_ONLY } from "../../testing/source-abilities";
import { LevelPath, RowId, type RowNode } from "../core/shared";
import { createGridState, transition, type GridState } from "../core/transition";
import { shallowEquals } from "../shell/store/snapshot-store";
import { select, topics, type Topic } from "./index";

// What a level and its rows show as they load and expand is tested with the
// transition that changes them. Here is what the cursor adds, and what every
// view promises to those who keep it.

const orders = LevelPath.root("orders");
const r1 = RowId.createForEntity(orders, "1");
const r2 = RowId.createForEntity(orders, "2");
const order = (rowKey: string): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { customer: `Customer ${rowKey}`, amount: 10 },
});

const start = createGridState(
  {
    rootLevelName: "orders",
    levels: {
      orders: { columns: [{ id: "customer" }, { id: "amount" }], childLevels: ["lines"] },
      lines: { columns: [], childLevels: [] },
    },
  },
  false,
  READ_ONLY,
);

/** Two loaded orders, the first expanded. */
const loaded: GridState = ((state) => {
  let next = state;
  state.effects.forEach((effect, ticket) => {
    if (effect.kind !== "fetch") return;
    next = transition(state, {
      kind: "result",
      ticket,
      result: { kind: "rowsFetched", nodes: [order("1"), order("2")] },
    }).state;
  });
  return transition(next, { kind: "command", command: { do: "setDetailsExpanded", rowId: r1, isExpanded: true } })
    .state;
})(start);

/** `loaded` after a command that moves the cursor. */
const moveCursor = (to: { readonly rowId: RowId; readonly colId?: string } | null): GridState =>
  transition(loaded, { kind: "command", command: { do: "moveCursor", to } }).state;
const onCell = moveCursor({ rowId: r1, colId: "customer" });

describe("selecting a view", () => {
  it("shows a cursor on a cell on that cell, and on no other cell nor any row", () => {
    expect(select(onCell, topics.cursor())).toEqual({ at: "cell", rowId: r1, colId: "customer" });
    expect(select(onCell, topics.cell(r1, "customer"))).toEqual({
      value: "Customer 1",
      writeState: undefined,
      writeId: undefined,
      isCursor: true,
      isInRange: false,
      isEditable: false,
      edit: null,
    });
    expect(select(onCell, topics.cell(r1, "amount"))?.isCursor).toBe(false);
    expect(select(onCell, topics.cell(r2, "customer"))?.isCursor).toBe(false);
    expect(select(onCell, topics.row(r1))?.isCursor).toBe(false);
  });

  it("shows a cursor on a whole row on the row, and on none of its cells", () => {
    const state = moveCursor({ rowId: r2 });
    expect(select(state, topics.cursor())).toEqual({ at: "row", rowId: r2 });
    expect(select(state, topics.row(r2))?.isCursor).toBe(true);
    expect(select(state, topics.row(r1))?.isCursor).toBe(false);
    expect(select(state, topics.cell(r2, "customer"))?.isCursor).toBe(false);
  });

  it("says whether the rows of a level start expanded, which Expand All and Collapse All change and one row does not", () => {
    const areExpandedByDefault = (state: GridState, path = orders) =>
      select(state, topics.level(path))?.areDetailsExpandedByDefault;
    const setAll = (state: GridState, path: LevelPath | null, areExpanded: boolean) =>
      transition(state, { kind: "command", command: { do: "setAllDetailsExpanded", path, areExpanded } });

    // Order 1 is expanded, and an order still starts collapsed.
    expect(areExpandedByDefault(loaded)).toBe(false);
    const expanded = setAll(loaded, orders, true);
    expect(areExpandedByDefault(expanded.state)).toBe(true);
    expect(isTopicCovered(expanded.invalidation, topics.level(orders))).toBe(true);
    // Only the orders were expanded, and not the rows of the levels under them.
    expect(areExpandedByDefault(expanded.state, LevelPath.child(orders, "1", "lines"))).toBe(false);

    const collapsed = setAll(expanded.state, null, false);
    expect(areExpandedByDefault(collapsed.state)).toBe(false);
    expect(isTopicCovered(collapsed.invalidation, topics.level(orders))).toBe(true);
  });

  it("gives the same fields for the same state, so nobody is woken for nothing", () => {
    const every: Topic<unknown>[] = [
      topics.grid(),
      topics.openLevels(),
      topics.cursor(),
      topics.level(orders),
      topics.rowSequence(orders),
      topics.listedRows(orders),
      ...[r1, r2].flatMap((rowId) => [topics.row(rowId), topics.rowValues(rowId), topics.cell(rowId, "customer")]),
    ];
    const command = { do: "setRowsSelected", rowIds: [r1, r2], areSelected: true } as const;
    const { state: selected } = transition(loaded, { kind: "command", command });
    expect(select(selected, topics.selectedRows())).toEqual([r1, r2]);
    expect(shallowEquals(select(selected, topics.selectedRows()), select(selected, topics.selectedRows()))).toBe(true);
    for (const topic of every) {
      expect(select(onCell, topic)).toBeDefined();
      expect(shallowEquals(select(onCell, topic), select(onCell, topic)), topic.kind).toBe(true);
    }
  });

  it("gives nothing for a level or a row that is not there, as one that React still draws may not be", () => {
    const gone = RowId.createForEntity(orders, "9");
    const closed = LevelPath.child(orders, "9", "lines");
    const missing: Topic<unknown>[] = [
      topics.level(closed),
      topics.rowSequence(closed),
      topics.listedRows(closed),
      topics.row(RowId.createForEntity(closed, "a")),
      topics.row(gone),
      topics.rowValues(gone),
      topics.cell(gone, "customer"),
    ];
    for (const topic of missing) expect(select(loaded, topic)).toBeUndefined();
  });
});
