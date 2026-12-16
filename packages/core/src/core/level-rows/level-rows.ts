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
import { parseRows, parseRowValues } from "./parse-rows";

/** By convention, only the functions here read its fields or make a new one. */
export type LevelRows = {
  readonly displayed: DisplayedRows;
  readonly sequence: DisplayedRowSequence;
};

/** The rows of a level whose rows have not come. */
export const NO_ROWS: LevelRows = {
  displayed: { rows: [], rowIndexById: new Map() },
  sequence: { rows: [] },
};

export type ReplaceNodesResult =
  /** `change` is null when they are the rows there were, and then `rows` is the same object. */
  | { readonly ok: true; readonly rows: LevelRows; readonly change: RowsChange | null }
  /** The grid cannot show what came. */
  | { readonly ok: false; readonly error: Error };

/** Puts what the data source answered with in place of the nodes that `rows`, of the level at `path`, were made from. */
export function replaceNodes(rows: LevelRows, path: GridPath, nodes: unknown): ReplaceNodesResult {
  const values = parseRowValues(nodes, rows.displayed);
  if (values !== null) {
    const { displayed, changed } = values;
    if (displayed === rows.displayed) return { ok: true, rows, change: null };
    return {
      ok: true,
      rows: { displayed, sequence: rows.sequence },
      change: { kind: "values", rowIds: changed },
    };
  }

  const parsed = parseRows(path, nodes, rows.displayed);
  if (!parsed.ok) return parsed;
  const { displayed } = parsed;
  const changed: RowId[] = [];
  for (const row of displayed.rows) {
    if (displayedRowById(rows.displayed, row.id) !== row) changed.push(row.id);
  }
  return {
    ok: true,
    rows: { displayed, sequence: sequenceOf(displayed.rows) },
    change: { kind: "order", rowIds: changed },
  };
}

/** Every row's content, by position and by id. */
export function displayedRows(rows: LevelRows): DisplayedRows {
  return rows.displayed;
}

/** The order of the rows, without their values. */
export function rowSequence(rows: LevelRows): DisplayedRowSequence {
  return rows.sequence;
}

export function displayedRow(rows: LevelRows, rowId: RowId): LevelRow | undefined {
  return displayedRowById(rows.displayed, rowId);
}

function sequenceOf(rows: readonly LevelRow[]): DisplayedRowSequence {
  return { rows: rows.map(({ id, kind, variant }) => ({ id, renderKey: id, kind, variant })) };
}
