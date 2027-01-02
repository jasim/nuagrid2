import { describe, expect, it } from "vitest";
import { DataSync } from "../data-sync";
import type { Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { LevelPath, RowId, type LevelRow, type RowNode } from "../shared";
import { createGridState, transition, type GridInput, type GridState } from "./index";

// Writing one cell costs the same in a small grid and in a large one (`docs/performance.md`). The same cell is written
// in both, and what the write replaced in the state is listed: a level or a row that it did not touch must be the very
// same object as before. This sees work that leaves new objects behind, and not a pass that only reads: the time of
// one is for `pnpm bench` to show.

const structure = {
  rootLevelName: "customers",
  levels: {
    customers: { columns: [{ id: "name" }], childLevels: ["orders"] },
    orders: { columns: [{ id: "total" }, { id: "note" }], childLevels: [] },
  },
};
const customers = LevelPath.root("customers");
const writtenLevel = LevelPath.child(customers, "customer-0", "orders");
const writtenRow = RowId.createForEntity(writtenLevel, "order-1");

type GridSize = { readonly customerCount: number; readonly ordersPerCustomer: number };

/** A grid with every customer expanded and every level loaded: one level of customers, and one of orders for each. */
function createLoadedGrid({ customerCount, ordersPerCustomer }: GridSize): GridState {
  const nodesAt = (path: LevelPath): readonly RowNode[] =>
    path === customers
      ? Array.from({ length: customerCount }, (_, index) => ({
          rowKey: `customer-${index}`,
          levelName: "customers",
          values: { name: `Customer ${index}` },
        }))
      : Array.from({ length: ordersPerCustomer }, (_, index) => ({
          rowKey: `order-${index}`,
          levelName: "orders",
          values: { total: index, note: "" },
        }));
  const answerEveryFetch = (state: GridState): GridState => {
    const answers: GridInput[] = [];
    state.effects.forEach((effect, ticket) => {
      if (effect.kind !== "fetch") return;
      answers.push({ kind: "result", ticket, result: { kind: "rowsFetched", nodes: nodesAt(effect.path) } });
    });
    return answers.reduce((before, answer) => transition(before, answer).state, state);
  };
  // The customers come first, and their rows open the levels of orders.
  return answerEveryFetch(answerEveryFetch(createGridState(structure, true, { writableLevelNames: ["orders"] })));
}

function writeTotal(state: GridState): GridState {
  const cells = [{ rowKey: RowId.rowKey(writtenRow), colId: "total", value: 500 }];
  const made = transition(state, { kind: "command", command: { do: "writeCells", path: writtenLevel, cells } });
  expect(made.reply).toMatchObject({ ok: true });
  return made.state;
}

function answerSaved(state: GridState): GridState {
  const tickets: Ticket[] = [];
  state.effects.forEach((effect, ticket) => void (effect.kind === "commit" && tickets.push(ticket)));
  const result = { kind: "commitAnswered", results: [{ kind: "saved" }] } as const;
  return transition(state, { kind: "result", ticket: tickets[0], result }).state;
}

/** What `after` does not share with `before`, by name. Both have the same levels open, with the same rows. */
function listReplaced(before: GridState, after: GridState) {
  const effectsStarted: string[] = [];
  const effectsCancelled: string[] = [];
  after.effects.forEach((effect, ticket) => {
    if (before.effects.get(ticket) !== effect) effectsStarted.push(effect.kind);
  });
  before.effects.forEach((effect, ticket) => {
    if (after.effects.get(ticket) !== effect) effectsCancelled.push(effect.kind);
  });

  const paths = OpenLevels.paths(before.openLevels);
  const rowsAt = (state: GridState, path: LevelPath) => state.rowsByLevel.get(path)!;
  const everyRowAt = (state: GridState, path: LevelPath) =>
    ListedRows.between(rowsAt(state, path), 0, ListedRows.count(rowsAt(state, path)));
  const fields = Object.keys(before) as (keyof GridState)[];
  return {
    effectsStarted,
    effectsCancelled,
    stateFields: fields.filter((field) => before[field] !== after[field]).sort(),
    levels: paths.filter((path) => rowsAt(before, path) !== rowsAt(after, path)),
    sequences: paths.filter(
      (path) => ListedRows.sequence(rowsAt(before, path)) !== ListedRows.sequence(rowsAt(after, path)),
    ),
    loads: paths.filter((path) => DataSync.loadAt(before.sync, path) !== DataSync.loadAt(after.sync, path)),
    rows: paths.flatMap((path) => {
      const rowsAfter = everyRowAt(after, path);
      return everyRowAt(before, path)
        .filter((row, position) => sourceOf(row) !== sourceOf(rowsAfter[position]))
        .map(({ id }) => id);
    }),
  };
}

/** The object that a row is read from. `ListedRows` makes the `LevelRow` around it at each read. */
const sourceOf = (row: LevelRow | undefined) => (row && "source" in row ? row.source : undefined);

/** Writes the cell and has it saved in a grid of `size`, and lists what each of the two replaced. */
function listReplacedByWrite(size: GridSize) {
  const loaded = createLoadedGrid(size);
  expect(OpenLevels.paths(loaded.openLevels)).toHaveLength(1 + size.customerCount);
  expect(ListedRows.count(loaded.rowsByLevel.get(writtenLevel)!)).toBe(size.ordersPerCustomer);

  const written = writeTotal(loaded);
  const saved = answerSaved(written);
  expect(DataSync.hasUnfinishedWrites(saved.sync)).toBe(false);
  expect(ListedRows.byId(saved.rowsByLevel.get(writtenLevel)!, writtenRow)?.values.total).toBe(500);
  return { write: listReplaced(loaded, written), save: listReplaced(written, saved) };
}

describe("a cell write replaces the written row and its level, and nothing of another row or level", () => {
  const onlyTheWrittenRow = {
    stateFields: ["effects", "rowsByLevel", "sync"],
    levels: [writtenLevel],
    sequences: [],
    loads: [],
    rows: [writtenRow],
  };
  // One answer for every size, so the sizes are also compared with each other.
  const expected = {
    write: { effectsStarted: ["commit"], effectsCancelled: [], ...onlyTheWrittenRow },
    save: { effectsStarted: [], effectsCancelled: ["commit"], ...onlyTheWrittenRow },
  };

  it.each([10, 10_000])("with %i levels open", (levelCount) => {
    expect(listReplacedByWrite({ customerCount: levelCount - 1, ordersPerCustomer: 3 })).toEqual(expected);
  });

  it.each([100, 100_000])("with %i rows in the level", (rowCount) => {
    expect(listReplacedByWrite({ customerCount: 1, ordersPerCustomer: rowCount })).toEqual(expected);
  });
});
