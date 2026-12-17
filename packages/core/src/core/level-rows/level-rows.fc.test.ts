import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rootPath, type RowKey, type TreeNode } from "../shared";
import {
  createLevelRows,
  displayedAmong,
  displayedRow,
  displayedRows,
  replaceNodes,
  rowCount,
  rowRefsBetween,
  rowSequence,
  rowsBetween,
  type LevelRows,
} from "./index";

const path = rootPath("orders");

const key = fc.constantFrom<RowKey>("a", "b", "c", "d", "e");
const kind = fc.constantFrom<TreeNode["kind"]>(undefined, "record", "computed-record", "summary");
const variant = fc.constantFrom(undefined, "opening", "closing");
const node: fc.Arbitrary<TreeNode> = fc
  .record({ rowKey: key, kind, variant, value: fc.nat(3) })
  .map(({ value, ...rest }) => ({ ...rest, levelName: "orders", values: { value } }));

/** What a host does to its rows between two fetches. It keeps the objects of the rows it leaves alone. */
type Edit = (rows: readonly unknown[]) => unknown[];
const changed = (part: fc.Arbitrary<Partial<TreeNode>>): fc.Arbitrary<Edit> =>
  fc.tuple(fc.nat(), part).map(
    ([at, next]) =>
      (rows) =>
        rows.map((row, index) => (index === at % rows.length ? { ...(row as TreeNode), ...next } : row)),
  );
const edit: fc.Arbitrary<Edit> = fc.oneof(
  { weight: 6, arbitrary: changed(fc.nat(3).map((value) => ({ values: { value } }))) },
  { weight: 1, arbitrary: changed(kind.map((next) => ({ kind: next }))) },
  { weight: 1, arbitrary: changed(variant.map((next) => ({ variant: next }))) },
  // A key that another row may have, which the grid refuses.
  { weight: 1, arbitrary: changed(key.map((rowKey) => ({ rowKey }))) },
  { weight: 1, arbitrary: changed(fc.constant({ values: null as never })) },
  // As from a server: equal rows, every one another object.
  { weight: 1, arbitrary: fc.constant<Edit>((rows) => rows.map((row) => ({ ...(row as TreeNode) }))) },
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

const NO_ROWS = createLevelRows(path);
const allRows = (rows: LevelRows) => {
  const shown = displayedRows(rows);
  return rowsBetween(shown, 0, rowCount(shown)).map((row) => row!);
};
const allRefs = (rows: LevelRows) => {
  const sequence = rowSequence(rows);
  return rowRefsBetween(sequence, 0, rowCount(sequence));
};
const shown = (rows: LevelRows) => ({ rows: allRows(rows), refs: allRefs(rows) });

describe("a level's rows", () => {
  it("are those of its latest answer, however they came to differ from the ones before", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(node, { selector: ({ rowKey }) => rowKey }),
        // Several edits may come between two fetches.
        fc.array(fc.array(edit, { maxLength: 3 }), { maxLength: 8 }),
        (initial, fetches) => {
          const loaded = replaceNodes(NO_ROWS, initial);
          if (!loaded.ok) throw loaded.error;
          let rows = loaded.rows;
          let held: readonly unknown[] = initial;

          for (const edits of fetches) {
            const nodes = edits.reduce<readonly unknown[]>((so, apply) => apply(so), held);
            const made = replaceNodes(rows, nodes);
            const afresh = replaceNodes(NO_ROWS, nodes);
            if (!made.ok || !afresh.ok) {
              // Refused for the same reason. The host is left with the rows the grid still shows.
              expect(made).toEqual(afresh);
              continue;
            }
            const before = shown(rows);
            const after = shown(made.rows);
            expect(after).toEqual(shown(afresh.rows));
            const displayed = displayedRows(made.rows);
            after.rows.forEach(({ id }, position) => {
              expect(displayedRow(displayed, id)).toBe(after.rows[position]);
            });
            const gone = before.rows.filter(({ id }) => !after.rows.some((row) => row.id === id));
            for (const { id } of gone) expect(displayedRow(displayed, id)).toBeUndefined();
            const ids = after.rows.map(({ id }) => id);
            expect(displayedAmong(displayed, [...before.rows].reverse().map(({ id }) => id))).toEqual(
              ids.filter((id) => !before.rows.every((row) => row.id !== id)),
            );

            // A row whose node is the same object is the same row, so it is not drawn again.
            const isKept = nodes.map((each) => held.includes(each));
            expect(after.rows.map((row) => before.rows.includes(row))).toEqual(isKept);

            const isInPlace = JSON.stringify(after.refs) === JSON.stringify(before.refs);
            const changedIds = ids.filter((_, position) => !isKept[position]);
            expect(made.change).toEqual(
              !isInPlace ? { kind: "order" } : changedIds.length === 0 ? null : { kind: "values", rowIds: changedIds },
            );
            if (made.change === null) {
              expect(made.rows).toBe(rows);
              expect(displayedRows(made.rows)).toBe(displayedRows(rows));
            } else {
              expect(displayedRows(made.rows)).not.toBe(displayedRows(rows));
            }
            // New values leave the order as it is, so the list of rows is not drawn again.
            if (isInPlace) expect(rowSequence(made.rows)).toBe(rowSequence(rows));
            rows = made.rows;
            held = nodes;
          }
        },
      ),
      { numRuns: 1000 },
    );
  });
});
