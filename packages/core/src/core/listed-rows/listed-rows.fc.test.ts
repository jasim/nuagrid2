import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NodeArrangement, NodeTable } from "../node-table";
import {
  createDraftKey,
  LevelPath,
  RowId,
  type ColId,
  type DraftRow,
  type PendingCell,
  type PendingRow,
  type PendingWrites,
  type RowKey,
  type RowNode,
  type Saved,
} from "../shared";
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
/** What a row is read from. */
const sourceOf = (rows: ListedRows, rowId: RowId) => {
  const row = ListedRows.byId(rows, rowId);
  return row && "source" in row ? row.source : undefined;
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
            for (const { id } of gone) expect(ListedRows.byId(made.rows, id)).toBeUndefined();
            const ids = after.rows.map(({ id }) => id);
            expect(
              ListedRows.idsAmong(
                made.rows,
                [...before.rows].reverse().map(({ id }) => id),
              ),
            ).toEqual(ids.filter((id) => !before.rows.every((row) => row.id !== id)));

            // A row is read from the node it came as, so a kept node is read back as the same object, and it is not drawn again.
            const isKept = nodes.map((each) => held.includes(each));
            expect(after.rows.map((row) => held.includes(sourceOf(made.rows, row.id)))).toEqual(isKept);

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
      readonly rows: readonly OwnRow[];
      readonly saves: readonly Save[];
      readonly isSorted: boolean;
    }
  | { readonly do: "save"; readonly save: Save }
  /** The pending cells and removes are these from now on. */
  | { readonly do: "pend"; readonly cells: readonly Cell[]; readonly removes: readonly RowKey[] }
  /** One thing the user or a commit does to the new rows. `at` picks one of them. */
  | { readonly do: "addNewRow"; readonly value: number }
  | { readonly do: "typeInNewRow"; readonly at: number; readonly value: number }
  | { readonly do: "sendNewRow"; readonly at: number }
  | { readonly do: "dropNewRow"; readonly at: number }
  /** The entry row becomes a new row. */
  | { readonly do: "typeInEntryRow"; readonly value: number }
  /** The level lists another entry row, if it offers one and lists none. */
  | { readonly do: "nextEntryRow" };
type Cell = { readonly rowKey: RowKey; readonly colId: ColId; readonly value: number };
type OwnRow = { readonly rowKey: RowKey; readonly total: number; readonly status: number };
type Save =
  | { readonly kind: "values"; readonly cell: Cell }
  | { readonly kind: "insert"; readonly row: OwnRow }
  | { readonly kind: "remove"; readonly rowKey: RowKey };

const cell: fc.Arbitrary<Cell> = fc.record({
  rowKey: key,
  colId: fc.constantFrom("total", "status"),
  value: fc.nat(3),
});
const ownRow: fc.Arbitrary<OwnRow> = fc.record({ rowKey: key, total: fc.nat(3), status: fc.nat(3) });
const save: fc.Arbitrary<Save> = fc.oneof(
  cell.map((each): Save => ({ kind: "values", cell: each })),
  ownRow.map((row): Save => ({ kind: "insert", row })),
  key.map((rowKey): Save => ({ kind: "remove", rowKey })),
);
const at = fc.nat(9);
const value = fc.nat(3);
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("answer" as const),
      rows: fc.uniqueArray(ownRow, { selector: ({ rowKey }) => rowKey }),
      saves: fc.array(save, { maxLength: 3 }),
      isSorted: fc.boolean(),
    }),
  },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("save" as const), save }) },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("pend" as const),
      cells: fc.uniqueArray(cell, { selector: ({ rowKey, colId }) => rowKey + colId, maxLength: 4 }),
      removes: fc.uniqueArray(key, { maxLength: 2 }),
    }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("addNewRow" as const), value }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("typeInNewRow" as const), at, value }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("sendNewRow" as const), at }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("dropNewRow" as const), at }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("typeInEntryRow" as const), value }) },
  { weight: 1, arbitrary: fc.constant<Step>({ do: "nextEntryRow" }) },
);

const SAVING = { status: "saving" } as const;
const EDITING = { status: "editing" } as const;

/** The judge: what the level should list, as plain arrays. */
type Model = {
  /** The own rows in order, or null before an answer. A sorted level places a row by the total it had when it was placed. */
  own: { rowKey: RowKey; values: Record<ColId, number>; placedBy: number }[] | null;
  isSorted: boolean;
  cells: readonly Cell[];
  removes: readonly RowKey[];
  newRows: DraftRow[];
  entryRowKey: RowKey | null;
};

function saveInModel(model: Model, saved: Save): void {
  const { own } = model;
  if (own === null) return;
  switch (saved.kind) {
    case "values": {
      const row = own.find(({ rowKey }) => rowKey === saved.cell.rowKey);
      if (row) row.values = { ...row.values, [saved.cell.colId]: saved.cell.value };
      return;
    }
    case "insert": {
      const { rowKey, ...values } = saved.row;
      const row = own.find((each) => each.rowKey === rowKey);
      if (row) row.values = values;
      else own.push({ rowKey, values, placedBy: values.total });
      if (model.isSorted) own.sort((a, b) => a.placedBy - b.placedBy);
      return;
    }
    case "remove":
      model.own = own.filter(({ rowKey }) => rowKey !== saved.rowKey);
  }
}

/** The key, kind and values of each row that should be listed. */
function expectedOf({ own, cells, newRows, entryRowKey }: Model) {
  if (own === null) return [];
  return [
    ...own.map(({ rowKey, values }) => {
      const written = cells.filter((each) => each.rowKey === rowKey);
      const pendingValues = Object.fromEntries(written.map(({ colId, value }) => [colId, value]));
      return [rowKey, "record", { ...values, ...pendingValues }];
    }),
    ...newRows.map(({ rowKey, values }) => [rowKey, "draft", values]),
    ...(entryRowKey === null ? [] : [[entryRowKey, "draft", {}]]),
  ];
}

describe("a level's rows, with the saves and the pending writes of the user", () => {
  it("are its own rows with each save in them and the pending values over them, then its new rows in order, then its entry row, and a change names each that is another", () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 16 }), fc.boolean(), (steps, offersEntryRow) => {
        let number = 0;
        const model: Model = {
          own: null,
          isSorted: false,
          cells: [],
          removes: [],
          newRows: [],
          entryRowKey: offersEntryRow ? createDraftKey(++number) : null,
        };
        let rows = ListedRows.create(path, undefined, model.entryRowKey);

        for (const each of steps) {
          const before = rows;
          const changedRowKeys = new Set<RowKey>();
          let made: ReturnType<typeof ListedRows.putSaved> | null = null;
          switch (each.do) {
            case "answer": {
              const nodes = each.rows.map(nodeOf);
              const table = NodeTable.create(nodes);
              if (!table.ok) throw new Error(table.problem);
              const byTotal = NodeArrangement.arrange(table.table, {
                compare: (a, b) => Number(a.values.total) - Number(b.values.total),
              });
              const replaced = ListedRows.replaceNodes(rows, each.isSorted ? byTotal : nodes, each.saves.map(savedOf));
              if (!replaced.ok) throw replaced.error;
              made = replaced;
              model.own = each.rows.map(({ rowKey, ...values }) => ({ rowKey, values, placedBy: values.total }));
              model.isSorted = each.isSorted;
              if (each.isSorted) model.own.sort((a, b) => a.placedBy - b.placedBy);
              for (const saved of each.saves) saveInModel(model, saved);
              break;
            }
            case "save":
              made = ListedRows.putSaved(rows, savedOf(each.save));
              saveInModel(model, each.save);
              break;
            case "pend":
              for (const { rowKey } of [...model.cells, ...each.cells]) changedRowKeys.add(rowKey);
              for (const rowKey of [...model.removes, ...each.removes]) changedRowKeys.add(rowKey);
              model.cells = each.cells;
              model.removes = each.removes;
              break;
            case "addNewRow":
            case "typeInEntryRow": {
              // An entry row is typed in only where one is listed.
              if (each.do === "typeInEntryRow" && (model.entryRowKey === null || model.own === null)) continue;
              const rowKey = each.do === "addNewRow" ? createDraftKey(++number) : model.entryRowKey!;
              if (each.do === "typeInEntryRow") model.entryRowKey = null;
              changedRowKeys.add(rowKey);
              model.newRows.push({ rowKey, writeId: ++number, values: { total: each.value }, state: EDITING });
              break;
            }
            case "typeInNewRow":
            case "sendNewRow":
            case "dropNewRow": {
              if (model.newRows.length === 0) continue;
              const index = each.at % model.newRows.length;
              const newRow = model.newRows[index];
              changedRowKeys.add(newRow.rowKey);
              if (each.do === "dropNewRow") model.newRows.splice(index, 1);
              else if (each.do === "sendNewRow") model.newRows[index] = { ...newRow, state: SAVING };
              else model.newRows[index] = { ...newRow, values: { ...newRow.values, status: each.value } };
              break;
            }
            case "nextEntryRow":
              if (!offersEntryRow || model.entryRowKey !== null) continue;
              model.entryRowKey = createDraftKey(++number);
              made = ListedRows.setEntryRowKey(rows, model.entryRowKey);
              break;
          }
          made ??= ListedRows.replacePending(rows, pendingOf(model), changedRowKeys);
          ({ rows } = made);

          expect(ListedRows.isLoaded(rows)).toBe(model.own !== null);
          expect(ListedRows.entryRowKey(rows)).toBe(model.entryRowKey);
          const listed = allRows(rows);
          expect(listed.map(({ id, kind, values }) => [RowId.rowKey(id), kind, values])).toEqual(expectedOf(model));
          expect(allRefs(rows)).toEqual(listed.map(({ id, kind }) => ({ id, kind, variant: undefined })));
          listed.forEach((row, position) => {
            expect(ListedRows.positionOf(rows, row.id)).toBe(position);
            expect(ListedRows.byId(rows, row.id)).toEqual(row);
            expect(ListedRows.byKey(rows, RowId.rowKey(row.id))).toEqual(row);
          });
          for (const { id, kind } of listed) {
            const rowKey = RowId.rowKey(id);
            const isMarked =
              kind === "draft"
                ? model.newRows.some((newRow) => newRow.rowKey === rowKey && newRow.state === SAVING)
                : model.removes.includes(rowKey);
            expect(ListedRows.pendingRowAt(rows, id)?.state).toBe(isMarked ? SAVING : undefined);
          }

          // What is not named is the same object, with the same mark. Nothing named, nothing is another.
          if (made.change === null) expect(rows).toBe(before);
          if (made.change?.kind !== "sequence") expect(ListedRows.sequence(rows)).toBe(ListedRows.sequence(before));
          const named = made.change?.kind === "values" ? made.change.rowIds : [];
          if (made.change?.kind !== "sequence" && named !== "all") {
            for (const { id } of listed) {
              if (named.includes(id)) continue;
              expect(sourceOf(rows, id)).toBe(sourceOf(before, id));
              expect(ListedRows.pendingRowAt(rows, id)).toEqual(ListedRows.pendingRowAt(before, id));
            }
          }
          // A new row stays the same object also when others come and go around it.
          for (const { rowKey } of model.newRows) {
            const id = RowId.createForEntity(path, rowKey);
            const sourceBefore = sourceOf(before, id);
            if (sourceBefore && !changedRowKeys.has(rowKey)) expect(sourceOf(rows, id)).toBe(sourceBefore);
          }
        }
      }),
      { numRuns: 1000 },
    );
  });
});

const nodeOf = ({ rowKey, ...values }: OwnRow): RowNode => ({ rowKey, levelName: "orders", values });

function savedOf(saved: Save): Saved {
  switch (saved.kind) {
    case "values":
      return { kind: "values", path, rowKey: saved.cell.rowKey, values: { [saved.cell.colId]: saved.cell.value } };
    case "insert":
      return { kind: "insert", path, node: nodeOf(saved.row) };
    case "remove":
      return { kind: "remove", path, rowKey: saved.rowKey };
  }
}

/** As Data sync gives it: each new row is made again, with the same values and state while they are. */
function pendingOf({ cells, removes, newRows }: Model): PendingWrites {
  const byRow = new Map<RowKey, Map<ColId, PendingCell>>();
  cells.forEach(({ rowKey, colId, value }, writeId) => {
    byRow.set(
      rowKey,
      (byRow.get(rowKey) ?? new Map<ColId, PendingCell>()).set(colId, { writeId, value, state: SAVING }),
    );
  });
  return {
    cells: byRow,
    removes: new Map(removes.map((rowKey): [RowKey, PendingRow] => [rowKey, { writeId: 0, state: SAVING }])),
    drafts: newRows.map((row) => ({ ...row })),
  };
}
