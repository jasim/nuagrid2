// One level's displayed rows: what they hold, and their order, as two values.
// A row whose `TreeNode` is the same object stays the same row object, and an
// order that is the same stays the same object, so a view of either that did
// not change wakes nobody.

import {
  displayedRowById,
  type DisplayedRows,
  type DisplayedRowSequence,
  type GridPath,
  type LevelRow,
  type RowId,
  type RowsChange,
} from "../shared";
import { readRows } from "./read-rows";

type Fields = {
  readonly displayed: DisplayedRows;
  readonly sequence: DisplayedRowSequence;
};

declare const hidden: unique symbol;
/** Read and changed only by the functions here. */
export type LevelRows = { readonly [hidden]: true };
const seal = (fields: Fields) => fields as unknown as LevelRows;
const open = (rows: LevelRows) => rows as unknown as Fields;

/** The rows of a level whose rows have not come. */
export const NO_ROWS: LevelRows = seal({ displayed: { rows: [], rowIndexById: new Map() }, sequence: { rows: [] } });

export type LevelRowsEdit =
  /** `change` is null when they are the rows there were, and then `rows` is the same object. */
  | { readonly ok: true; readonly rows: LevelRows; readonly change: RowsChange | null }
  /** The grid cannot show what came. */
  | { readonly ok: false; readonly error: Error };

/** The rows of the level at `path` made from what its adapter answered with, in place of `rows`. */
export function withNodes(rows: LevelRows, path: GridPath, nodes: unknown): LevelRowsEdit {
  const before = open(rows);
  const read = readRows(path, nodes, before.displayed);
  if (!read.ok) return read;
  const { displayed } = read;
  if (displayed === before.displayed) return { ok: true, rows, change: null };

  const sequence = sequenceOf(displayed.rows, before.sequence);
  const changed: RowId[] = [];
  for (const row of displayed.rows) {
    if (displayedRowById(before.displayed, row.id) !== row) changed.push(row.id);
  }
  return {
    ok: true,
    rows: seal({ displayed, sequence }),
    change: { kind: sequence === before.sequence ? "values" : "order", rows: changed },
  };
}

/** Every row's content, by position and by id. */
export function displayedRows(rows: LevelRows): DisplayedRows {
  return open(rows).displayed;
}

/** The order of the rows, without their values. */
export function rowSequence(rows: LevelRows): DisplayedRowSequence {
  return open(rows).sequence;
}

export function displayedRow(rows: LevelRows, id: RowId): LevelRow | undefined {
  return displayedRowById(open(rows).displayed, id);
}

/** The order of `rows`: the same object as `before` when that already says it. */
function sequenceOf(rows: readonly LevelRow[], before: DisplayedRowSequence): DisplayedRowSequence {
  const isUnchanged =
    before.rows.length === rows.length &&
    before.rows.every(({ id, kind, variant }, index) => {
      const row = rows[index];
      return id === row.id && kind === row.kind && variant === row.variant;
    });
  if (isUnchanged) return before;
  return { rows: rows.map(({ id, kind, variant }) => ({ id, renderKey: id, kind, variant })) };
}
