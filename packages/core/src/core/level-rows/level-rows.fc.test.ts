import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rootPath, type RowKey, type TreeNode } from "../shared";
import { displayedRow, displayedRows, NO_ROWS, replaceNodes, rowSequence, type LevelRows } from "./index";

const path = rootPath("orders");

const key = fc.constantFrom<RowKey>("a", "b", "c", "d", "e");
const kind = fc.constantFrom<TreeNode["kind"]>(undefined, "record", "computed-record", "summary");
const variant = fc.constantFrom(undefined, "opening", "closing");
const node: fc.Arbitrary<TreeNode> = fc
  .record({ rowKey: key, kind, variant, value: fc.nat(3) })
  .map(({ value, ...rest }) => ({ ...rest, levelName: "orders", columns: { value } }));

/** What a host does to its rows between two fetches. It keeps the objects of the rows it leaves alone. */
type Edit = (rows: readonly unknown[]) => unknown[];
const changed = (part: fc.Arbitrary<Partial<TreeNode>>): fc.Arbitrary<Edit> =>
  fc.tuple(fc.nat(), part).map(
    ([at, next]) =>
      (rows) =>
        rows.map((row, index) => (index === at % rows.length ? { ...(row as TreeNode), ...next } : row)),
  );
const edit: fc.Arbitrary<Edit> = fc.oneof(
  { weight: 6, arbitrary: changed(fc.nat(3).map((value) => ({ columns: { value } }))) },
  { weight: 1, arbitrary: changed(kind.map((next) => ({ kind: next }))) },
  { weight: 1, arbitrary: changed(variant.map((next) => ({ variant: next }))) },
  // A key that another row may have, which the grid refuses.
  { weight: 1, arbitrary: changed(key.map((rowKey) => ({ rowKey }))) },
  { weight: 1, arbitrary: changed(fc.constant({ columns: null as never })) },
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

const shown = (rows: LevelRows) => ({ displayed: displayedRows(rows), sequence: rowSequence(rows) });
/** What the list of rows shows of each, without its values. */
const placesOf = (rows: LevelRows) => rowSequence(rows).rows.map((row) => [row.id, row.kind, row.variant]);

describe("a level's rows", () => {
  it("are those of its latest answer, however they came to differ from the ones before", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(node, { selector: ({ rowKey }) => rowKey }),
        // Several edits may come between two fetches.
        fc.array(fc.array(edit, { maxLength: 3 }), { maxLength: 8 }),
        (initial, fetches) => {
          const loaded = replaceNodes(NO_ROWS, path, initial);
          if (!loaded.ok) throw loaded.error;
          let rows = loaded.rows;
          let held: readonly unknown[] = initial;

          for (const edits of fetches) {
            const nodes = edits.reduce<readonly unknown[]>((so, apply) => apply(so), held);
            const made = replaceNodes(rows, path, nodes);
            const afresh = replaceNodes(NO_ROWS, path, nodes);
            if (!made.ok || !afresh.ok) {
              // Refused for the same reason. The host is left with the rows the grid still shows.
              expect(made).toEqual(afresh);
              continue;
            }
            expect(shown(made.rows)).toEqual(shown(afresh.rows));

            // A row whose node is the same object is not drawn again, and every other row is named.
            const before = new Map(displayedRows(rows).rows.map((row) => [row.id, row]));
            const isKept = (index: number) => {
              const row = displayedRows(made.rows).rows[index];
              return before.get(row.id) === row;
            };
            const kept = nodes.map((each) => held.includes(each));
            expect(nodes.map((_, index) => isKept(index))).toEqual(kept);
            const ids = displayedRows(made.rows).rows.map((row) => row.id);
            for (const id of ids) expect(displayedRow(made.rows, id)?.id).toBe(id);

            if (made.change === null) {
              expect(made.rows).toBe(rows);
            } else {
              expect(made.change.rowIds).toEqual(ids.filter((_, index) => !kept[index]));
              const isInPlace = JSON.stringify(placesOf(made.rows)) === JSON.stringify(placesOf(rows));
              expect(made.change.kind).toBe(isInPlace ? "values" : "order");
              if (isInPlace) {
                // New values leave the order as it is, so it is neither drawn nor indexed again.
                expect(rowSequence(made.rows)).toBe(rowSequence(rows));
                expect(displayedRows(made.rows).rowIndexById).toBe(displayedRows(rows).rowIndexById);
              }
            }
            rows = made.rows;
            held = nodes;
          }
        },
      ),
      { numRuns: 1000 },
    );
  });
});
