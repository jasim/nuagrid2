import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LevelPath, type RowKey, type RowNode } from "../shared";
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
            expect(ListedRows.idsAmong(made.rows, [...before.rows].reverse().map(({ id }) => id))).toEqual(
              ids.filter((id) => !before.rows.every((row) => row.id !== id)),
            );

            // A row is read from the node it came as, so a kept node is read back as the same object, and it is not drawn again.
            const isKept = nodes.map((each) => held.includes(each));
            expect(after.rows.map((row) => held.includes(ListedRows.nodeById(made.rows, row.id)))).toEqual(isKept);

            const isInPlace = JSON.stringify(after.refs) === JSON.stringify(before.refs);
            const changedIds = ids.filter((_, position) => !isKept[position]);
            expect(made.change).toEqual(
              !isInPlace ? { kind: "sequence" } : changedIds.length === 0 ? null : { kind: "values", rowIds: changedIds },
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
