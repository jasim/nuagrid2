// What the grid asks a data source to save, what it answers, and what those
// saves do to a level's rows. Data sync keeps the writes and makes
// `PendingWrites` and `Saved` from them; whoever holds a level's rows reads
// those two. It imports only types.

import type { ColId, RowKey } from "./identity";
import type { LevelPath } from "./level-path";
import type { ChromeRow, DraftRow, RowNode } from "./level-row";

/** One change to a level's rows, as the data source is asked to save it. */
export type CommitOp =
  /** A cell's new value. `row` is the row's values as last shown before the change. */
  | { readonly kind: "set"; readonly rowKey: RowKey; readonly colId: ColId; readonly value: unknown; readonly row: Readonly<Record<ColId, unknown>> }
  /** A new row, for position `atIndex` of the level or its end. The key of `node` is the grid's own: the answer may give the saved row another. */
  | { readonly kind: "insert"; readonly node: RowNode; readonly atIndex?: number }
  | { readonly kind: "remove"; readonly rowKey: RowKey };

/** What a data source may say of a save it made. What it leaves out is as it was sent, or as it was. */
export type WriteAnswer = {
  /** For a set: the values the row now has, all of them or those that differ from what was sent. */
  readonly values?: Readonly<Record<ColId, unknown>>;
  /** For an insert: the saved row, under the key the data source gave it. Left out, the saved row is taken to be the one sent, key and all. */
  readonly node?: RowNode;
  /** The level's chrome rows, all of them. */
  readonly chromeRows?: readonly ChromeRow[];
  /** New values of the level's master row. */
  readonly parentValues?: Readonly<Record<ColId, unknown>>;
};

/** How the save of one op went. */
export type CommitResult = { readonly status: "fulfilled"; readonly value?: WriteAnswer };

/** A save the data source confirmed, as the rows of the level at `path` take it. */
export type Saved =
  | { readonly kind: "values"; readonly path: LevelPath; readonly rowKey: RowKey; readonly values: Readonly<Record<ColId, unknown>> }
  /** A new row. It goes where the draft it was stands. */
  | { readonly kind: "insert"; readonly path: LevelPath; readonly node: RowNode }
  | { readonly kind: "remove"; readonly path: LevelPath; readonly rowKey: RowKey }
  /** All the level's chrome rows. */
  | { readonly kind: "chromeRows"; readonly path: LevelPath; readonly chromeRows: readonly ChromeRow[] };

/** What the writes of a level that are not saved do to its rows. */
export type PendingWrites = {
  /** The cells written, each with the value to show in place of the row's own. */
  readonly cells: ReadonlyMap<RowKey, ReadonlyMap<ColId, PendingCell>>;
  /** The rows removed. One that is "saving" is not to be listed. */
  readonly removes: ReadonlyMap<RowKey, RowWriteState>;
  /** The new rows, in the order they were made. */
  readonly drafts: readonly DraftRow[];
};

export type PendingCell = { readonly value: unknown; readonly state: CellWriteState };

/** Where the write to a cell stands. */
export type CellWriteState = { readonly status: "saving" };

/** Where the remove of a row stands. */
export type RowWriteState = { readonly status: "saving" };

/**
 * How a promise that waited for a write ended: the write was saved, or it left
 * the list unsent, or the grid was disposed before it was answered.
 */
export type WriteOutcome = "saved" | "cancelled" | "disposed";
