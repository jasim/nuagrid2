import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NodeArrangement, NodeTable } from "../node-table";
import {
  createDraftKey,
  LevelPath,
  RowId,
  type ColId,
  type DraftRow,
  type LevelRow,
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
const kind = fc.constantFrom<RowNode["kind"]>(undefined, "record", "computed-record", "summary", "static");
const variant = fc.constantFrom(undefined, "opening", "closing");
const node: fc.Arbitrary<RowNode> = fc
  .record({ rowKey: key, kind, variant, depth: fc.constantFrom(undefined, 0, 1, 2), value: fc.nat(3) })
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
  { weight: 1, arbitrary: changed(fc.nat(2).map((depth) => ({ depth }))) },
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
const WHOLE_LIST = { query: {}, page: { number: 1 } };
const allRows = (rows: ListedRows) => ListedRows.between(rows, 0, ListedRows.count(rows)).map((row) => row!);
const allReferences = (rows: ListedRows) => {
  const sequence = ListedRows.sequence(rows);
  return ListedRows.referencesBetween(sequence, 0, ListedRows.count(sequence));
};
/** What a row is read from. */
const sourceOf = (rows: ListedRows, rowId: RowId) => {
  const row = ListedRows.byId(rows, rowId);
  return row && "source" in row ? row.source : undefined;
};
const listing = (rows: ListedRows) => ({ rows: allRows(rows), references: allReferences(rows) });
const nodeOfRow = (row: LevelRow) => (row as { readonly source: RowNode }).source;
/** The key, kind, variant and depth of each row, which a change of the values leaves alone. */
const placesOf = ({ rows, references }: ReturnType<typeof listing>) =>
  JSON.stringify(references.map((reference, position) => [reference, nodeOfRow(rows[position]).depth ?? 0]));

describe("a level's listed rows", () => {
  it("are those of its latest answer, however they came to differ from the ones before", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(node, { selector: ({ rowKey }) => rowKey }),
        // Several edits may come between two fetches.
        fc.array(fc.array(edit, { maxLength: 3 }), { maxLength: 8 }),
        (initial, fetches) => {
          const loaded = ListedRows.replaceNodes(NO_ROWS, WHOLE_LIST, { nodes: initial }, [], "every", null);
          if (!loaded.ok) throw loaded.error;
          let rows = loaded.rows;
          let held: readonly unknown[] = initial;

          for (const edits of fetches) {
            const nodes = edits.reduce<readonly unknown[]>((so, editRows) => editRows(so), held);
            const made = ListedRows.replaceNodes(rows, WHOLE_LIST, { nodes }, [], "every", null);
            const afresh = ListedRows.replaceNodes(NO_ROWS, WHOLE_LIST, { nodes }, [], "every", null);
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
            const keptFlags = nodes.map((each) => held.includes(each));
            expect(after.rows.map((row) => held.includes(sourceOf(made.rows, row.id)))).toEqual(keptFlags);

            const isInPlace = placesOf(after) === placesOf(before);
            const changedIds = ids.filter((_, position) => !keptFlags[position]);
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
      /** The records and the subtotals. A sorted answer has no subtotals. */
      readonly rows: readonly OwnRow[];
      readonly hasOpeningBalance: boolean;
      /** The keys of the summary rows that end the level. */
      readonly closing: readonly RowKey[];
      readonly saves: readonly Save[];
      readonly isSorted: boolean;
      /** The answer is the end of the list. A page that is not lists no new row. */
      readonly isLastPage: boolean;
      readonly rowKeyCursorStaysOn: RowKey | null;
    }
  /** The cursor leaves the row it stays on. */
  | { readonly do: "leaveRow" }
  /** The answer to a commit, which can have many rows. */
  | { readonly do: "save"; readonly saves: readonly Save[] }
  /** Which rows are collapsed from now on. */
  | { readonly do: "collapse"; readonly rowKeys: readonly RowKey[] }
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
type OwnRow = {
  readonly rowKey: RowKey;
  readonly kind: "record" | "summary" | "static";
  readonly depth: number;
  readonly total: number;
  readonly status: number;
};
type Save =
  | { readonly kind: "values"; readonly cell: Cell }
  | { readonly kind: "insert"; readonly row: OwnRow }
  | { readonly kind: "remove"; readonly rowKey: RowKey };

const cell: fc.Arbitrary<Cell> = fc.record({
  rowKey: key,
  colId: fc.constantFrom("total", "status"),
  value: fc.nat(3),
});
const ownRow: fc.Arbitrary<OwnRow> = fc.record({
  rowKey: key,
  kind: fc.constantFrom("record", "record", "record", "summary", "static"),
  depth: fc.nat(2),
  total: fc.nat(3),
  status: fc.nat(3),
});
const singleSave: fc.Arbitrary<Save> = fc.oneof(
  cell.map((each): Save => ({ kind: "values", cell: each })),
  ownRow.map((row): Save => ({ kind: "insert", row: { ...row, kind: "record" } })),
  key.map((rowKey): Save => ({ kind: "remove", rowKey })),
);
/** Saves that go into the rows together, oldest first. No server gives a new row the key of a row it has just removed or made. */
const saves: fc.Arbitrary<readonly Save[]> = fc
  .array(singleSave, { maxLength: 4 })
  .map((all) =>
    all.filter(
      (each, index) =>
        each.kind !== "insert" ||
        !all
          .slice(0, index)
          .some(
            (other) =>
              other.kind !== "values" &&
              (other.kind === "insert" ? other.row.rowKey : other.rowKey) === each.row.rowKey,
          ),
    ),
  );
const at = fc.nat(9);
const value = fc.nat(3);
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("answer" as const),
      rows: fc.uniqueArray(ownRow, { selector: ({ rowKey }) => rowKey }),
      hasOpeningBalance: fc.boolean(),
      closing: fc.constantFrom([], ["tax", "total"], ["blank", "total"], ["total"]),
      saves,
      isSorted: fc.boolean(),
      isLastPage: fc.boolean(),
      rowKeyCursorStaysOn: fc.option(key),
    }),
  },
  { weight: 2, arbitrary: fc.constant<Step>({ do: "leaveRow" }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("save" as const), saves }) },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant("collapse" as const), rowKeys: fc.uniqueArray(key, { maxLength: 3 }) }),
  },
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

type ModelRow = {
  rowKey: RowKey;
  kind: OwnRow["kind"];
  depth: number;
  values: Record<ColId, number>;
  placedBy: number;
};

/** The judge: what the level should list, as plain arrays. */
type Model = {
  /** The own rows in order, or null before an answer. A sorted level places a row by the total it had when it was placed. */
  own: ModelRow[] | null;
  /** The own row that the last answer left out. */
  rowKeyListedForCursor: RowKey | null;
  collapsed: readonly RowKey[];
  isSorted: boolean;
  /** Its new rows are listed, and a saved one is put among its own. */
  isLastPage: boolean;
  cells: readonly Cell[];
  removes: readonly RowKey[];
  newRows: DraftRow[];
  entryRowKey: RowKey | null;
};

/** All the rows that an answer brings, in the data source's order. */
function rowsOfAnswer({ rows, hasOpeningBalance, closing, isSorted }: Extract<Step, { do: "answer" }>): OwnRow[] {
  const balance = (rowKey: RowKey): OwnRow => ({
    rowKey,
    kind: rowKey === "blank" ? "static" : "summary",
    depth: 0,
    total: 0,
    status: 0,
  });
  return [
    ...(hasOpeningBalance ? [balance("opening")] : []),
    ...(isSorted ? rows.map((row): OwnRow => ({ ...row, kind: "record" })) : rows),
    ...closing.map(balance),
  ];
}

/** `rows` as the ones that stand above the new rows and the summaries and static rows that end the level, which stand below them. */
function splitAtClosing(rows: readonly ModelRow[]): readonly [ModelRow[], ModelRow[]] {
  const canClose = ({ kind, depth }: ModelRow) => kind !== "record" && depth === 0;
  const closing = rows.filter((_, index) => rows.slice(index).every(canClose));
  return [rows.filter((row) => !closing.includes(row)), closing];
}

/** Sorts the records, which are together in a sorted level: any other row is above all of them or below. */
function sortRecords(rows: readonly ModelRow[]): ModelRow[] {
  const first = rows.findIndex(({ kind }) => kind === "record");
  const records = rows.filter(({ kind }) => kind === "record").sort((a, b) => a.placedBy - b.placedBy);
  return first < 0 ? [...rows] : [...rows.slice(0, first), ...records, ...rows.slice(first + records.length)];
}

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
      const { rowKey, kind, depth: _depth, ...values } = saved.row;
      const row = own.find((each) => each.rowKey === rowKey);
      if (row) Object.assign(row, { kind, values });
      else if (model.isLastPage) {
        // A saved new row stands under no other row, and above the level's total, until an answer places it.
        const [above, closing] = splitAtClosing(own);
        model.own = [...above, { rowKey, kind, depth: 0, values, placedBy: values.total }, ...closing];
      }
      return;
    }
    case "remove":
      model.own = own.filter(({ rowKey }) => rowKey !== saved.rowKey);
      if (model.rowKeyListedForCursor === saved.rowKey) model.rowKeyListedForCursor = null;
  }
}

/** Leaves out what no user can do: only a record can be removed, and no new row has the key of another kind. */
function savesOnRecords(
  rows: readonly { readonly rowKey: RowKey; readonly kind: OwnRow["kind"] }[],
  all: readonly Save[],
): readonly Save[] {
  const isBesideTheData = (rowKey: RowKey) => rows.some((row) => row.rowKey === rowKey && row.kind !== "record");
  return all.filter(
    (each) => each.kind === "values" || !isBesideTheData(each.kind === "insert" ? each.row.rowKey : each.rowKey),
  );
}

/** Puts saves that go in together into the model, one at a time. */
function saveAllInModel(model: Model, all: readonly Save[]): void {
  for (const saved of savesOnRecords(model.own ?? [], all)) saveInModel(model, saved);
  if (model.isSorted && model.own !== null) model.own = sortRecords(model.own);
}

/** Puts the row that the cursor stays on back among those of an answer that left it out: one further in than the nearest that it was under, and there above the first that was below it, unless it would take that from another row. It is under records only, and above the closing rows. */
function listForCursorInModel(model: Model, before: readonly ModelRow[], rowKey: RowKey | null): void {
  const own = model.own!;
  const position = before.findIndex((each) => each.rowKey === rowKey);
  model.rowKeyListedForCursor = null;
  if (position < 0 || own.some((each) => each.rowKey === rowKey)) return;
  const row = before[position];
  const came = (each: ModelRow) => own.find((other) => other.rowKey === each.rowKey);
  const isUnder = (above: ModelRow, index: number) =>
    before.slice(index + 1, position + 1).every(({ depth }) => depth > above.depth);
  const aboveBefore = before
    .slice(0, position)
    .filter((each, index) => isUnder(each, index))
    .filter((each) => came(each)?.kind === "record")
    .at(-1);
  const above = aboveBefore && came(aboveBefore)!;
  const depth = above ? above.depth + 1 : 0;
  // The rows under a row are the deeper ones that follow it, up to the first that is not.
  const under = (rows: readonly ModelRow[], each: ModelRow) => {
    const after = rows.slice(rows.indexOf(each) + 1);
    const end = after.findIndex((other) => other.depth <= each.depth);
    return end === -1 ? after : after.slice(0, end);
  };
  const belowBefore = before
    .slice(position + 1)
    .filter((each) => !aboveBefore || under(before, aboveBefore).includes(each));
  const beside = above ? under(own, above) : splitAtClosing(own)[0];
  const below = belowBefore
    .flatMap((each) => came(each) ?? [])
    .find((each) => beside.includes(each) && (each === beside[0] || each.depth === depth));
  const first = above ? own.indexOf(above) + 1 : 0;
  own.splice(below ? own.indexOf(below) : first + beside.length, 0, { ...row, depth });
  model.rowKeyListedForCursor = rowKey;
  // The rule of the data source's sort no longer holds: a saved new row goes below the others.
  model.isSorted = false;
}

/** Each row, then, unless it is collapsed, what is read of the deeper rows that follow it. Only a record is ever collapsed. */
function readByDepth(rows: readonly ModelRow[], collapsed: readonly RowKey[]): readonly ModelRow[] {
  if (rows.length === 0) return [];
  const [first, ...rest] = rows;
  const end = rest.findIndex(({ depth }) => depth <= first.depth);
  const under = end === -1 ? rest : rest.slice(0, end);
  return [
    first,
    ...(first.kind === "record" && collapsed.includes(first.rowKey) ? [] : readByDepth(under, collapsed)),
    ...readByDepth(rest.slice(under.length), collapsed),
  ];
}

/** The key, kind and values of each row that should be listed. */
function expectedOf({ own, collapsed, isLastPage, cells, newRows, entryRowKey }: Model) {
  if (own === null) return [];
  const rowOf = ({ rowKey, kind, values }: ModelRow) => {
    const written = cells.filter((each) => each.rowKey === rowKey);
    const pendingValues = Object.fromEntries(written.map(({ colId, value }) => [colId, value]));
    return [rowKey, kind, { ...values, ...pendingValues }];
  };
  const [above, closing] = splitAtClosing(readByDepth(own, collapsed));
  return [
    ...above.map(rowOf),
    ...(isLastPage ? newRows : []).map(({ rowKey, values }) => [rowKey, "draft", values]),
    ...(entryRowKey === null || !isLastPage ? [] : [[entryRowKey, "draft", {}]]),
    ...closing.map(rowOf),
  ];
}

describe("a level's rows, with the saves and the pending writes of the user", () => {
  it("are its own rows that no collapsed one hides, with each save in them and the pending values over them, then on the last page its new rows in order and its entry row, then the summaries that end the level, and a change names each that is another", () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 16 }), fc.boolean(), (steps, hasEntryRow) => {
        let number = 0;
        const model: Model = {
          own: null,
          rowKeyListedForCursor: null,
          collapsed: [],
          isSorted: false,
          isLastPage: true,
          cells: [],
          removes: [],
          newRows: [],
          entryRowKey: hasEntryRow ? createDraftKey(++number) : null,
        };
        let rows = ListedRows.create(path, undefined, model.entryRowKey);

        for (const each of steps) {
          const before = rows;
          const changedRowKeys = new Set<RowKey>();
          let made: ReturnType<typeof ListedRows.putSaved> | null = null;
          const isExpanded = (rowId: RowId) => !model.collapsed.includes(RowId.rowKey(rowId));
          switch (each.do) {
            case "answer": {
              const answer = rowsOfAnswer(each);
              const nodes = answer.map(nodeOf);
              const table = NodeTable.create(nodes);
              if (!table.ok) throw new Error(table.problem);
              const byTotal = NodeArrangement.arrange(table.table, {
                compare: (a, b) => Number(a.values.total) - Number(b.values.total),
              });
              const replaced = ListedRows.replaceNodes(
                rows,
                WHOLE_LIST,
                { nodes: each.isSorted ? byTotal : nodes, page: { number: 1, isLast: each.isLastPage } },
                savesOnRecords(answer, each.saves).map(savedOf),
                isExpanded,
                each.rowKeyCursorStaysOn,
              );
              if (!replaced.ok) throw replaced.error;
              made = replaced;
              const ownBefore = model.own ?? [];
              model.own = answer.map(({ rowKey, kind, depth, ...values }) => ({
                rowKey,
                kind,
                depth,
                values,
                placedBy: values.total,
              }));
              model.isSorted = each.isSorted;
              model.isLastPage = each.isLastPage;
              if (each.isSorted) model.own = sortRecords(model.own);
              saveAllInModel(model, each.saves);
              listForCursorInModel(model, ownBefore, each.rowKeyCursorStaysOn);
              break;
            }
            case "leaveRow":
              made = ListedRows.removeRowListedForCursor(rows, isExpanded);
              if (model.rowKeyListedForCursor !== null)
                saveInModel(model, { kind: "remove", rowKey: model.rowKeyListedForCursor });
              break;
            case "save":
              made = ListedRows.putSaved(rows, savesOnRecords(model.own ?? [], each.saves).map(savedOf), isExpanded);
              saveAllInModel(model, each.saves);
              break;
            case "collapse":
              model.collapsed = each.rowKeys;
              made = ListedRows.relist(rows, isExpanded);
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
              const isEntryRowListed = model.entryRowKey !== null && model.own !== null && model.isLastPage;
              if (each.do === "typeInEntryRow" && !isEntryRowListed) continue;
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
              if (!hasEntryRow || model.entryRowKey !== null) continue;
              model.entryRowKey = createDraftKey(++number);
              made = ListedRows.setEntryRowKey(rows, model.entryRowKey);
              break;
          }
          made ??= ListedRows.replacePending(rows, pendingOf(model), changedRowKeys);
          ({ rows } = made);

          expect(ListedRows.isLoaded(rows)).toBe(model.own !== null);
          expect(ListedRows.rowKeyListedForCursor(rows)).toBe(model.rowKeyListedForCursor);
          expect(ListedRows.entryRowKey(rows)).toBe(model.isLastPage ? model.entryRowKey : null);
          const listed = allRows(rows);
          expect(listed.map(({ id, kind, values }) => [RowId.rowKey(id), kind, values])).toEqual(expectedOf(model));
          expect(allReferences(rows)).toEqual(listed.map(({ id, kind }) => ({ id, kind, variant: undefined })));
          listed.forEach((row, position) => {
            expect(ListedRows.positionOf(rows, row.id)).toBe(position);
            expect(ListedRows.byId(rows, row.id)).toEqual(row);
            expect(ListedRows.byKey(rows, RowId.rowKey(row.id))).toEqual(row);
          });
          // A hidden row is there when asked for by its id, and at no position.
          const loaded = allRows(ListedRows.listEveryLoadedRow(rows));
          expect(loaded.map(({ id }) => RowId.rowKey(id))).toEqual(
            expectedOf({ ...model, collapsed: [] }).map(([rowKey]) => rowKey),
          );
          loaded.forEach((row, position) => {
            const isListed = listed.some(({ id }) => id === row.id);
            expect(ListedRows.byId(rows, row.id)).toEqual(row);
            expect(ListedRows.isHidden(rows, row.id)).toBe(!isListed);
            const above = loaded
              .slice(0, position)
              .reverse()
              .find(({ id }) => listed.some((each) => each.id === id));
            expect(ListedRows.rowIdHiding(rows, row.id)).toBe(isListed ? undefined : above?.id);
            if (!isListed) expect(ListedRows.positionOf(rows, row.id)).toBe(-1);
          });
          for (const { id, kind } of loaded) {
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
            for (const { id } of loaded) {
              if (named.includes(id)) continue;
              expect(sourceOf(rows, id)).toBe(sourceOf(before, id));
              expect(ListedRows.pendingRowAt(rows, id)).toEqual(ListedRows.pendingRowAt(before, id));
            }
          }
          // A new row stays the same object also when others come and go around it.
          for (const { rowKey } of model.newRows) {
            const id = RowId.createForEntity(path, rowKey);
            const sourceBefore = sourceOf(before, id);
            if (sourceBefore && model.isLastPage && !changedRowKeys.has(rowKey))
              expect(sourceOf(rows, id)).toBe(sourceBefore);
          }
        }
      }),
      { numRuns: 1000 },
    );
  });
});

const nodeOf = ({ rowKey, kind, depth, ...values }: OwnRow): RowNode => ({
  rowKey,
  levelName: "orders",
  kind,
  depth,
  values,
});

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
