// What the grid asks a data source to save, what it answers, and what those
// saves do to a level's rows. Data sync keeps the writes and makes
// `PendingWrites` and `Saved` from them; whoever holds a level's rows reads
// those two. It imports only types.

import type { ColId, RowKey } from "./identity";
import type { LevelPath } from "./level-path";
import type { ChromeRow } from "./level-row";

/** One change to a level's rows, as the data source is asked to save it. */
export type CommitOp =
  /** A cell's new value. `row` is the row's values as last shown before the change. */
  { readonly kind: "set"; readonly rowKey: RowKey; readonly colId: ColId; readonly value: unknown; readonly row: Readonly<Record<ColId, unknown>> };

/** What a data source may say of a save it made. What it leaves out is as it was sent, or as it was. */
export type WriteAnswer = {
  /** The values the row now has: all of them, or those that differ from what was sent. */
  readonly values?: Readonly<Record<ColId, unknown>>;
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
  /** All the level's chrome rows. */
  | { readonly kind: "chromeRows"; readonly path: LevelPath; readonly chromeRows: readonly ChromeRow[] };

/** What the writes of a level that are not saved do to its rows. */
export type PendingWrites = {
  /** The cells written, each with the value to show in place of the row's own. */
  readonly cells: ReadonlyMap<RowKey, ReadonlyMap<ColId, PendingCell>>;
};

export type PendingCell = { readonly value: unknown; readonly state: CellWriteState };

/** Where the write to a cell stands. */
export type CellWriteState = { readonly status: "saving" };
