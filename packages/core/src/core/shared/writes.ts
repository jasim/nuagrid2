// What the grid asks a data source to save, what it answers, and what those
// saves do to a level's rows. Data sync keeps the writes and makes
// `PendingWrites` and `Saved` from them; whoever holds a level's rows reads
// those two. It imports only types.

import type { ColId, RowKey } from "./identity";
import type { LevelPath } from "./level-path";
import type { ChromeRow, DraftRow, RowNode } from "./level-row";

/** One change to a level's rows, as the data source is asked to save it. */
export type CommitOperation =
  /** A cell's new value. `valuesBefore` is the row's values as last listed before the change. */
  | {
      readonly kind: "set";
      readonly rowKey: RowKey;
      readonly colId: ColId;
      readonly value: unknown;
      readonly valuesBefore: Readonly<Record<ColId, unknown>>;
    }
  /** A new row, for position `rowIndex` of the level or its end. The key of `node` is the grid's own: the answer may give the saved row another. */
  | { readonly kind: "insert"; readonly node: RowNode; readonly rowIndex?: number }
  | { readonly kind: "remove"; readonly rowKey: RowKey };

/** What a data source may say of a save it made. What it leaves out the grid keeps as it was sent, or as it was, except `node`. */
export type WriteAnswer = {
  /** For a set: the values the row now has, all of them or those that differ from what was sent. */
  readonly values?: Readonly<Record<ColId, unknown>>;
  /**
   * For an insert: the saved row, under the key the data source gave it. An
   * insert that is saved must have it. Only the data source knows what its server
   * does with a new row, so one whose server does not send the row back answers
   * from what it knows: with the row as it was sent when the server keeps the
   * grid's key, and otherwise that the save is unclear.
   */
  readonly node?: RowNode;
  /** The level's chrome rows, all of them. */
  readonly chromeRows?: readonly ChromeRow[];
  /** New values of the level's master row. */
  readonly parentValues?: Readonly<Record<ColId, unknown>>;
};

/** How the save of one operation went. */
export type CommitResult =
  | { readonly status: "saved"; readonly value?: WriteAnswer }
  /** The data source refused it, and nothing changed. */
  | { readonly status: "refused"; readonly reason: unknown }
  /** The data source cannot say whether it was saved. */
  | { readonly status: "unclear"; readonly reason: unknown };

/** A save the data source confirmed, as the rows of the level at `path` take it. */
export type Saved =
  | {
      readonly kind: "values";
      readonly path: LevelPath;
      readonly rowKey: RowKey;
      readonly values: Readonly<Record<ColId, unknown>>;
    }
  /** A new row. It goes where the draft it was stands. */
  | { readonly kind: "insert"; readonly path: LevelPath; readonly node: RowNode }
  | { readonly kind: "remove"; readonly path: LevelPath; readonly rowKey: RowKey }
  /** All the level's chrome rows. */
  | { readonly kind: "chromeRows"; readonly path: LevelPath; readonly chromeRows: readonly ChromeRow[] };

/** What the writes of a level that are not saved do to its rows. */
export type PendingWrites = {
  /** The cells written, each with the value to show in place of the row's own. */
  readonly cells: ReadonlyMap<RowKey, ReadonlyMap<ColId, PendingCell>>;
  /** The rows removed. One that is "saving" is not to be listed. One whose remove failed is, with its mark. */
  readonly removes: ReadonlyMap<RowKey, RowWriteState>;
  /** The new rows, in the order they were made. */
  readonly drafts: readonly DraftRow[];
};

/** The newest write to a cell, by its id. */
export type PendingCell = { readonly writeId: number; readonly value: unknown; readonly state: CellWriteState };

/**
 * Why a write is not saved and waits for the user: the data source refused it,
 * or could not say whether it saved it. `reason` is what the data source gave.
 */
export type WriteFailure = { readonly status: "refused" | "unclear"; readonly reason: unknown };

/** Where the write to a cell stands. */
export type CellWriteState = { readonly status: "saving" } | WriteFailure;

/** Where the remove of a row stands. */
export type RowWriteState = { readonly status: "saving" } | WriteFailure;

/**
 * How a promise that waited for a write ended: by the first answer to the
 * write, or because it left the list unsent, or because the grid was disposed
 * before it was answered. It does not wait for a retry.
 */
export type WriteOutcome = "saved" | "refused" | "unclear" | "cancelled" | "disposed";

/** What a host is told of a write once its answer has come. `writeId` is the write's `id`, by which a failed one is retried or cancelled. The key of a new row in `operation` is its draft's. */
export type WriteEvent =
  /** `saved` is what the data source now has, as the rows take it. */
  | {
      readonly kind: "writeSaved";
      readonly path: LevelPath;
      readonly writeId: number;
      readonly operation: CommitOperation;
      readonly saved: Saved;
    }
  /** The write stays, marked, until the user retries it, cancels it or writes over it. */
  | {
      readonly kind: "writeFailed";
      readonly path: LevelPath;
      readonly writeId: number;
      readonly operation: CommitOperation;
      readonly failure: WriteFailure;
    };
