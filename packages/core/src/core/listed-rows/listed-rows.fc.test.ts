import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NodeArrangement, NodeTable } from "../node-table";
import { LevelPath, RowId, type ColId, type PendingCell, type RowKey, type RowNode, type Saved } from "../shared";
import { ListedRows } from "./index";

const path = LevelPath.root("orders");

const key = fc.constantFrom<RowKey>("a", "b", "c", "d", "e");
const kind = fc.constantFrom<RowNode["kind"]>(undefined, "record", "computed-record", "summary");
const variant = fc.constantFrom(undefined, "opening", "closing");
const node: fc.Arbitrary<RowNode> = fc
  .record({ rowKey: key, kind, variant, value: fc.nat(3) })
  .map(({ value, ...rest }) => ({ ...rest, levelName: "orders", values: { value } }));

/** What a host does to its rows between two fetches. It keeps the objects of the rows it leaves alone. */
type Edit = (rows: readonly unknown[]) => unknown[];
const changed = (part: fc.Arbitrary<Partial<RowNode>>): fc.Arbitrary<Edit> =>
  fc.tuple(fc.nat(), part).map(
    ([at, next]) =>
      (rows) =>
        rows.map((row, index) => (index === at % rows.length ? { ...(row as RowNode), ...next } : row)),
  );
const edit: fc.Arbitrary<Edit> = fc.oneof(
  { weight: 6, arbitrary: changed(fc.nat(3).map((value) => ({ values: { value } }))) },
  { weight: 1, arbitrary: changed(kind.map((next) => ({ kind: next }))) },
  { weight: 1, arbitrary: changed(variant.map((next) => ({ variant: next }))) },
  // A key that another row may have, which the grid refuses.
  { weight: 1, arbitrary: changed(key.map((rowKey) => ({ rowKey }))) },
  { weight: 1, arbitrary: changed(fc.constant({ values: null as never })) },
  // As from a server: equal rows, every one another object.
  { weight: 1, arbitrary: fc.constant<Edit>((rows) => rows.map((row) => ({ ...(row as RowNode) }))) },
  { weight: 1, arbitrary: fc.constant<Edit>((rows) => [...rows].reverse()) },
  {
    weight: 1,
    arbitrary: fc.nat().map(
      (at): Edit =>
        (rows) =>
          rows.filter((_, index) => index !== at % rows.length),
    ),
  },
  { weight: 1, arbitrary: node.map((added): Edit => (rows) => [...rows, added]) },
);

const NO_ROWS = ListedRows.create(path);
const allRows = (rows: ListedRows) => ListedRows.between(rows, 0, ListedRows.count(rows)).map((row) => row!);
const allRefs = (rows: ListedRows) => {
  const sequence = ListedRows.sequence(rows);
  return ListedRows.refsBetween(sequence, 0, ListedRows.count(sequence));
};
const listing = (rows: ListedRows) => ({ rows: allRows(rows), refs: allRefs(rows) });

describe("a level's listed rows", () => {
  it("are those of its latest answer, however they came to differ from the ones before", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(node, { selector: ({ rowKey }) => rowKey }),
        // Several edits may come between two fetches.
        fc.array(fc.array(edit, { maxLength: 3 }), { maxLength: 8 }),
        (initial, fetches) => {
          const loaded = ListedRows.replaceNodes(NO_ROWS, initial);
          if (!loaded.ok) throw loaded.error;
          let rows = loaded.rows;
          let held: readonly unknown[] = initial;

          for (const edits of fetches) {
            const nodes = edits.reduce<readonly unknown[]>((so, apply) => apply(so), held);
            const made = ListedRows.replaceNodes(rows, nodes);
            const afresh = ListedRows.replaceNodes(NO_ROWS, nodes);
            if (!made.ok || !afresh.ok) {
              // Refused for the same reason. The host is left with the rows the grid still shows.
              expect(made).toEqual(afresh);
              continue;
            }
            const before = listing(rows);
            const after = listing(made.rows);
            expect(after).toEqual(listing(afresh.rows));
            after.rows.forEach(({ id }, position) => {
              expect(ListedRows.byId(made.rows, id)).toEqual(after.rows[position]);
            });
            const gone = before.rows.filter(({ id }) => !after.rows.some((row) => row.id === id));
            for (const { id } of gone) {
              expect(ListedRows.byId(made.rows, id)).toBeUndefined();
              expect(ListedRows.nodeById(made.rows, id)).toBeUndefined();
            }
            const ids = after.rows.map(({ id }) => id);
            expect(
              ListedRows.idsAmong(
                made.rows,
                [...before.rows].reverse().map(({ id }) => id),
              ),
            ).toEqual(ids.filter((id) => !before.rows.every((row) => row.id !== id)));

            // A row is read from the node it came as, so a kept node is read back as the same object, and it is not drawn again.
            const isKept = nodes.map((each) => held.includes(each));
            expect(after.rows.map((row) => held.includes(ListedRows.nodeById(made.rows, row.id)))).toEqual(isKept);

            const isInPlace = JSON.stringify(after.refs) === JSON.stringify(before.refs);
            const changedIds = ids.filter((_, position) => !isKept[position]);
            expect(made.change).toEqual(
              !isInPlace
                ? { kind: "sequence" }
                : changedIds.length === 0
                  ? null
                  : { kind: "values", rowIds: changedIds },
            );
            if (made.change === null) {
              expect(made.rows).toBe(rows);
            } else {
              expect(made.rows).not.toBe(rows);
            }
            // New values leave the order as it is, so the list of rows is not drawn again.
            if (isInPlace) expect(ListedRows.sequence(made.rows)).toBe(ListedRows.sequence(rows));
            rows = made.rows;
            held = nodes;
          }
        },
      ),
      { numRuns: 1000 },
    );
  });
});

/** What a level goes through, with the user's writes among it. Cells are named by row and column. */
type Step =
  | {
      readonly do: "answer";
      readonly rows: readonly { readonly rowKey: RowKey; readonly total: number; readonly status: number }[];
      readonly saves: readonly Cell[];
      readonly isSorted: boolean;
    }
  | { readonly do: "save"; readonly cell: Cell }
  /** The pending cells are these from now on. */
  | { readonly do: "pend"; readonly cells: readonly Cell[] };
type Cell = { readonly rowKey: RowKey; readonly colId: ColId; readonly value: number };

const cell: fc.Arbitrary<Cell> = fc.record({
  rowKey: key,
  colId: fc.constantFrom("total", "status"),
  value: fc.nat(3),
});
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    do: fc.constant("answer" as const),
    rows: fc.uniqueArray(fc.record({ rowKey: key, total: fc.nat(3), status: fc.nat(3) }), {
      selector: ({ rowKey }) => rowKey,
    }),
    saves: fc.array(cell, { maxLength: 3 }),
    isSorted: fc.boolean(),
  }),
  fc.record({ do: fc.constant("save" as const), cell }),
  fc.record({
    do: fc.constant("pend" as const),
    cells: fc.uniqueArray(cell, { selector: ({ rowKey, colId }) => rowKey + colId, maxLength: 4 }),
  }),
);

describe("a level's rows, with the saves and the pending writes of the user", () => {
  it("are its own rows with each save in its row and the pending values over them, and a change names each that is another", () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        let rows = NO_ROWS;
        // The judge: the own rows in order, or null before an answer, and the pending cells.
        let own: { rowKey: RowKey; values: Record<ColId, number> }[] | null = null;
        let pending: readonly Cell[] = [];
        const save = ({ rowKey, colId, value }: Cell) => {
          const row = own?.find((each) => each.rowKey === rowKey);
          if (row) row.values = { ...row.values, [colId]: value };
        };

        for (const each of steps) {
          const before = rows;
          let made: ReturnType<typeof ListedRows.putSaved>;
          if (each.do === "answer") {
            const nodes = each.rows.map(({ rowKey, ...values }): RowNode => ({ rowKey, levelName: "orders", values }));
            const table = NodeTable.create(nodes);
            if (!table.ok) throw new Error(table.problem);
            const byTotal = NodeArrangement.arrange(table.table, {
              compare: (a, b) => Number(a.values.total) - Number(b.values.total),
            });
            const replaced = ListedRows.replaceNodes(rows, each.isSorted ? byTotal : nodes, each.saves.map(savedOf));
            if (!replaced.ok) throw replaced.error;
            made = replaced;
            own = each.rows.map(({ rowKey, ...values }) => ({ rowKey, values }));
            if (each.isSorted) own.sort((a, b) => a.values.total! - b.values.total!);
            each.saves.forEach(save);
          } else if (each.do === "save") {
            made = ListedRows.putSaved(rows, savedOf(each.cell));
            save(each.cell);
          } else {
            const changedRowKeys = new Set([...pending, ...each.cells].map(({ rowKey }) => rowKey));
            pending = each.cells;
            made = ListedRows.replacePending(rows, pendingOf(pending), changedRowKeys);
          }
          ({ rows } = made);

          expect(ListedRows.isLoaded(rows)).toBe(own !== null);
          const expected = (own ?? []).map(({ rowKey, values }) => {
            const written = pending.filter((other) => other.rowKey === rowKey);
            return [rowKey, { ...values, ...Object.fromEntries(written.map(({ colId, value }) => [colId, value])) }];
          });
          const listed = allRows(rows);
          expect(listed.map(({ id, values }) => [RowId.rowKey(id), values])).toEqual(expected);
          for (const { id, values } of listed) expect(ListedRows.nodeById(rows, id)?.values).toEqual(values);

          // What is not named is the same object. Nothing named, nothing is another.
          if (made.change === null) expect(rows).toBe(before);
          const named = made.change?.kind === "values" ? made.change.rowIds : [];
          if (made.change?.kind !== "sequence" && named !== "all") {
            for (const { id } of listed)
              if (!named.includes(id)) expect(ListedRows.nodeById(rows, id)).toBe(ListedRows.nodeById(before, id));
          }
        }
      }),
      { numRuns: 1000 },
    );
  });
});

const savedOf = ({ rowKey, colId, value }: Cell): Saved => ({
  kind: "values",
  path,
  rowKey,
  values: { [colId]: value },
});

function pendingOf(cells: readonly Cell[]) {
  const byRow = new Map<RowKey, Map<ColId, PendingCell>>();
  cells.forEach(({ rowKey, colId, value }, writeId) => {
    byRow.set(
      rowKey,
      (byRow.get(rowKey) ?? new Map<ColId, PendingCell>()).set(colId, { writeId, value, state: { status: "saving" } }),
    );
  });
  return { cells: byRow, removes: new Map(), drafts: [] };
}
