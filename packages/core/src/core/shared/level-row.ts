// The universal row shape and the input nodes it comes from.
//
// Listed-row derivation emits a uniform `LevelRow` regardless of source
// kind (`record`, `draft`, `computed-record`, `group-header`, `summary`,
// `chrome`). Consumers and renderers branch on `kind` (and optional opaque
// `variant`) for display; the grid's interaction layer branches only through
// `capabilitiesFor(kind)` — never on `kind` directly.
//
// A row is made from what its owner holds, and holds nothing more: the row of
// a node is `createLevelRow(rowId, node)`, and of a new one
// `createDraftLevelRow(rowId, draft)`, made again when read. What stays the same
// object while a row is unchanged is its `source`, never the row.
//
// How the rows of a level are kept and read is the business of `listed-rows`.

import { capabilitiesFor } from "./capabilities";
import type { ColId, RowKey } from "./identity";
import type { LevelPath } from "./level-path";
import type { RowId } from "./row-id";
import type { RowKind } from "./row-kind";
import type { WriteFailure } from "./writes";

export type { RowKind };
export { ROW_KINDS } from "./row-kind";

export type ChromeRow = {
  // Stable key inside its scope — a level snapshot's chromeRows array, or a
  // parent node's childChromeRows for that child level.
  readonly rowKey: RowKey;
  readonly values: Readonly<Record<ColId, unknown>>;
  readonly variant?: string;
};

/** A new row that is not saved. The saved row has another key, which the data source gives it. */
export type DraftRow = {
  /** Made by `createDraftKey`. */
  readonly rowKey: RowKey;
  /** The write that holds the row, by its id. Null for the entry row, which no write holds until the user has entered a value in it. */
  readonly writeId: number | null;
  readonly values: Readonly<Record<ColId, unknown>>;
  readonly state: DraftRowState;
  readonly variant?: string;
};

/**
 * Where a draft stands. One that is "saving", from when it is submitted until
 * the answer comes, is read-only: its save may fail, and an edit that waited
 * behind it would then have no row to go to. One whose save failed takes edits
 * again, and is not saved until the user retries.
 */
export type DraftRowState = { readonly status: "editing" } | { readonly status: "saving" } | WriteFailure;

/** Whether a cell value is empty: `null`, `undefined` or `""`. */
export function isEmptyCellValue(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

export type LevelOptions = {
  /**
   * Whether the level takes new rows, when its data source can write it too:
   * `addDraft` is accepted, and an entry row, the blank row that a new row is
   * typed into, is listed below the level's rows. False if unset.
   */
  readonly canCreateDrafts?: boolean;
};

/** The kinds a host may give a row. The grid itself makes rows of the other kinds. */
export const ROW_NODE_KINDS = ["record", "computed-record", "group-header", "summary"] as const;

/** What a heading says of the rows under it. Who makes the groups says it too: the grid counts nothing. */
export type GroupRowFacts = {
  /** The column whose values made the group. */
  readonly colId: ColId;
  /** What the rows of the group have in common in that column, and null where they have no value there. */
  readonly key: unknown;
  /** The text of the heading. */
  readonly label: string;
  /** How many rows the group holds, without the headings among them. */
  readonly count: number;
};

/**
 * A row as the host gives it: the node a data source holds for a row of one of
 * `ROW_NODE_KINDS`. The rows of a tree, and headings with the rows of their
 * groups, are nodes of one level, in the order they are listed, each with its
 * `depth`.
 *
 * A node is immutable, and so is everything in it. The grid takes a node that
 * is the same object in the same place to be unchanged, child levels included,
 * and does not draw it again. To change a row, pass a new node for it and for
 * each row above it; the others may be the same objects.
 */
export type RowNode = {
  readonly rowKey: RowKey;
  readonly levelName: string;
  /**
   * How far in the row stands: a whole number, 0 when it is left out, which is the
   * top. The deeper rows that follow a row are under it, and are hidden while it is
   * collapsed. The data source puts the rows in that order; the grid takes any
   * depths as they come.
   */
  readonly depth?: number;
  /** By column. A heading's are its totals, and a column that has none there shows nothing. */
  readonly values: Readonly<Record<ColId, unknown>>;
  /** What a heading shows: a node of kind `group-header` must have it, and it is not read in any other. */
  readonly group?: GroupRowFacts;
  /**
   * The rows of each child level (`LevelSchema.childLevels`) under this row, by
   * level name. Only `createInMemoryDataSource` reads them: a grid fetches each
   * level alone, so a fetch answers with the rows of its own level.
   */
  readonly childLevels?: Readonly<Record<string, RowNode | readonly RowNode[]>>;
  readonly childChromeRows?: Readonly<Record<string, readonly ChromeRow[]>>;
  readonly kind?: (typeof ROW_NODE_KINDS)[number];
  readonly variant?: string;
};

// Discriminated union: render and level-assembly branch on `kind` (and
// optional opaque `variant`); the interaction layer branches only via
// `capabilitiesFor(kind)`.
export type LevelRow =
  | {
      readonly kind: "record";
      readonly id: RowId;
      readonly isSelectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: RowNode;
      readonly variant?: string;
    }
  | {
      readonly kind: "computed-record";
      readonly id: RowId;
      readonly isSelectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: RowNode;
      readonly variant?: string;
    }
  | {
      readonly kind: "draft";
      readonly id: RowId;
      readonly isSelectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: DraftRow;
      readonly variant?: string;
    }
  | {
      /** A heading over the rows of a group. `source.group` has its label and count, and `values` its totals. */
      readonly kind: "group-header";
      readonly id: RowId;
      readonly isSelectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: RowNode;
      readonly variant?: string;
    }
  | {
      readonly kind: "summary";
      readonly id: RowId;
      readonly isSelectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: RowNode;
      readonly variant?: string;
    }
  | {
      readonly kind: "chrome";
      readonly id: RowId;
      readonly isSelectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: ChromeRow;
      readonly variant?: string;
    };

export type LevelRowOfKind<Kind extends RowKind> = Extract<LevelRow, { kind: Kind }>;

export type NodeBackedLevelRow = Extract<LevelRow, { kind: (typeof ROW_NODE_KINDS)[number] }>;

export type DraftLevelRow = Extract<LevelRow, { kind: "draft" }>;

export type ChromeLevelRow = Extract<LevelRow, { kind: "chrome" }>;

/** The kind of the row a node is. A node that does not say is a record. */
export function rowKindOf(node: RowNode): NodeBackedLevelRow["kind"] {
  return node.kind ?? "record";
}

/** How far in the row of a node stands. A node that does not say is at the top. */
export function depthOf(node: RowNode): number {
  return node.depth ?? 0;
}

/** The row of `node`, whose id is `rowId`. A new object each time: what stays the same is the node. */
export function createLevelRow(rowId: RowId, node: RowNode): NodeBackedLevelRow {
  const kind = rowKindOf(node);
  return {
    kind,
    id: rowId,
    isSelectable: capabilitiesFor(kind).isSelectable,
    values: node.values,
    source: node,
    ...(node.variant !== undefined ? { variant: node.variant } : {}),
  };
}

/** The row of `draft`, whose id is `rowId`: a new object each time, as with `createLevelRow`. */
export function createDraftLevelRow(rowId: RowId, draft: DraftRow): DraftLevelRow {
  return {
    kind: "draft",
    id: rowId,
    isSelectable: capabilitiesFor("draft").isSelectable,
    values: draft.values,
    source: draft,
    ...(draft.variant !== undefined ? { variant: draft.variant } : {}),
  };
}

export function isNodeBackedRow(row: LevelRow): row is NodeBackedLevelRow {
  switch (row.kind) {
    case "record":
    case "computed-record":
    case "group-header":
    case "summary":
      return true;
    case "draft":
    case "chrome":
      return false;
  }
}

export function isChromeRow(row: LevelRow): row is ChromeLevelRow {
  return row.kind === "chrome";
}

export function chromeSourceOf(row: LevelRow): ChromeRow | null {
  return isChromeRow(row) ? row.source : null;
}
