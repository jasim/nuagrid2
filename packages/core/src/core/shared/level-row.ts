// Row data types (`RowNode`, `DraftRow`, `ChromeRow`) and the uniform view
// shape (`LevelRow`) produced when reading rows from `ListedRows`.
//
// `ListedRows` projects every row into a `LevelRow` discriminated by `kind`
// (`record`, `draft`, `computed-record`, `group-header`, `summary`, `chrome`).
// Renderers branch on `kind` (and optional opaque `variant`) for presentation,
// while core interaction code branches through `capabilitiesFor(kind)`.
//
// `createLevelRow` and `createDraftLevelRow` allocate a fresh `LevelRow`
// wrapper on each read, while reference stability for unchanged rows sits on the
// underlying `source` (`RowNode` or `DraftRow`), not on the `LevelRow` wrapper.

import { capabilitiesFor } from "./capabilities";
import type { ColId, RowKey } from "./identity";
import type { LevelPath } from "./level-path";
import type { RowId } from "./row-id";
import type { RowKind } from "./row-kind";
import type { WriteFailure } from "./writes";

// ============================================================================
// Types
// ============================================================================

/** Uniform row projection returned by `ListedRows` reads, discriminated by `kind`. */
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

export type NodeBackedLevelRow = Extract<LevelRow, { kind: (typeof ROW_NODE_KINDS)[number] }>;

export type DraftLevelRow = Extract<LevelRow, { kind: "draft" }>;

export type ChromeLevelRow = Extract<LevelRow, { kind: "chrome" }>;

/** The `RowKind` values a data source can return in `RowNode.kind` (the grid creates `"draft"` rows, and nothing supplies `"chrome"` rows yet). */
export const ROW_NODE_KINDS = ["record", "computed-record", "group-header", "summary"] as const;

/**
 * Immutable row record supplied by a data source for one level. Tree nodes and
 * group headers with their member rows all appear in flat listed order, with
 * `depth` encoding nesting.
 *
 * Never mutate a `RowNode` or its nested fields in place. When the grid sees
 * the same `RowNode` object reference at the same position across fetches, it
 * skips re-rendering that row (and `InMemoryDataSource` skips reloading
 * unchanged `childLevels`). To update a row, create a new `RowNode` object.
 */
export type RowNode = {
  readonly rowKey: RowKey;
  readonly levelName: string;
  /**
   * Non-negative integer outline depth (`0` when omitted). Consecutive rows
   * with a greater `depth` following this row are treated as its descendants
   * and hidden when this row is collapsed.
   */
  readonly depth?: number;
  /** Cell values keyed by `ColId` (on a `"group-header"`, holds group aggregates). */
  readonly values: Readonly<Record<ColId, unknown>>;
  /** Required when `kind` is `"group-header"`, ignored on all other row kinds. */
  readonly group?: GroupRowFacts;
  /**
   * The rows of the detail levels under this row, keyed by child level name. Read
   * only by `createInMemoryDataSource`. The grid ignores them, and fetches each
   * level separately.
   */
  readonly childLevels?: Readonly<Record<string, RowNode | readonly RowNode[]>>;
  /**
   * `false` when the user cannot expand this row to see its detail levels, as
   * when a report knows that they have no rows. The row then has no expansion
   * control.
   *
   * Leave it out when the data source does not know whether there are any, and
   * where the user can add the first one: they expand the row to reach the blank
   * row there. The grid never works this out from `childLevels`.
   *
   * `true` is the same as leaving it out. It does not make a row expandable whose
   * level has no child levels, or whose `kind` has no details, such as a total.
   */
  readonly canExpandDetails?: boolean;
  /**
   * `true` when this row did not match the search itself, and the data source
   * returned it only because a row under it did. A search for "mango" returns
   * "Fruits" too, so that the user sees where "Mango" belongs: "Fruits" has
   * `isListedOnlyForSearchResultDescendant: true`, and "Mango" leaves the field out.
   *
   * The renderer mutes the row, so that it does not look like a result. The grid
   * expands it when the rows of a new search arrive, so that the match is not
   * hidden under it.
   */
  readonly isListedOnlyForSearchResultDescendant?: boolean;
  readonly kind?: (typeof ROW_NODE_KINDS)[number];
  readonly variant?: string;
};

/** Metadata carried by a `"group-header"` `RowNode` describing the group it heads. */
export type GroupRowFacts = {
  /** Column whose values formed this group. */
  readonly colId: ColId;
  /** Group key shared by member rows, or `null` for the blank group. */
  readonly key: unknown;
  /** Display label rendered in the group header. */
  readonly label: string;
  /** Number of non-header member rows in the group (supplied by the data source or `layOutByGroups`). */
  readonly count: number;
};

/** Unsaved draft row or blank entry row, listed below a level's own rows and above the summary rows that end it. When saved, the data source assigns the final `rowKey`. */
export type DraftRow = {
  /** Temporary key generated by `createDraftKey`. */
  readonly rowKey: RowKey;
  /** ID of the backing `"insert"` write in `DataSync`, or `null` for an unedited entry row. */
  readonly writeId: number | null;
  readonly values: Readonly<Record<ColId, unknown>>;
  readonly state: DraftRowState;
  readonly variant?: string;
};

/**
 * Lifecycle state of a `DraftRow`:
 * - `"editing"`: unsubmitted draft or entry row that accepts edits.
 * - `"saving"`: queued or in flight, so it is read-only until settled and no cell edit
 *   waits on an insert that may fail.
 * - `WriteFailure`: commit failed (`"refused"` or `"unclear"`), so it accepts edits
 *   again and waits for an explicit retry or cancel.
 */
export type DraftRowState = { readonly status: "editing" } | { readonly status: "saving" } | WriteFailure;

/** Non-focusable structural chrome row (for example a divider or a banner) scoped to a level. Nothing supplies one to the grid yet, and a total is a `"summary"` `RowNode`. */
export type ChromeRow = {
  /** Stable key within its level. */
  readonly rowKey: RowKey;
  readonly values: Readonly<Record<ColId, unknown>>;
  readonly variant?: string;
};

/** How the user opens a row: with Enter, or with a press on one of its cells. */
export type RowActivationGesture = "enter" | "press";

/** Optional per-level schema settings read by the core. */
export type LevelOptions = {
  /**
   * When `true` (and the level is writable in `SourceAbilities`), enables
   * `addDraft` and displays an entry row below the level's rows and above
   * the summary rows that end it, such as a total. Defaults to `false`.
   */
  readonly canCreateDrafts?: boolean;
  /**
   * How the user opens a row of this level: with Enter on a cell that has nothing
   * of its own to do, with a press on a cell, or either. The grid then tells the
   * `rowActivated` listeners, and with no listener nothing happens. Omitted:
   * neither, and Enter there is left to the page.
   */
  readonly activatesRowsOn?: readonly RowActivationGesture[];
  /**
   * Whether the rows of this level can be selected, by the user and from your code. Say
   * `false` where your app has nothing to do with them, such as the lines of an order
   * in a table that deletes the selected orders. Defaults to `true`.
   */
  readonly areRowsSelectable?: boolean;
  /** Whether the rows of this level show their detail levels until someone toggles them. Omitted: as the grid's option of the same name says. */
  readonly areDetailsExpandedByDefault?: boolean;
  /** Whether the rows under a row of this level (`RowNode.depth`) are listed until someone collapses it. Omitted: as the grid's option of the same name says. */
  readonly areRowsExpandedByDefault?: boolean;
};

// ============================================================================
// Constructors
// ============================================================================

/** Wraps `node` and `rowId` in a fresh `NodeBackedLevelRow` (`source` carries reference stability, not the returned wrapper). */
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

/** Wraps `draft` and `rowId` in a fresh `DraftLevelRow`. */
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

// ============================================================================
// Reads
// ============================================================================

/** Returns `node.kind`, defaulting to `"record"` when omitted. */
export function rowKindOf(node: RowNode): NodeBackedLevelRow["kind"] {
  return node.kind ?? "record";
}

/** Returns `node.depth`, defaulting to `0` when omitted. */
export function depthOf(node: RowNode): number {
  return node.depth ?? 0;
}

/** Returns `true` when `row` comes from a `RowNode` the data source supplied (every kind but `"draft"` and `"chrome"`). */
export function isNodeBackedLevelRow(row: LevelRow): row is NodeBackedLevelRow {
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

/** Returns `true` when `row` is a chrome row. */
export function isChromeLevelRow(row: LevelRow): row is ChromeLevelRow {
  return row.kind === "chrome";
}

/** Returns the `ChromeRow` behind `row`, or `null` when `row` is of another kind. */
export function chromeSourceOf(row: LevelRow): ChromeRow | null {
  return isChromeLevelRow(row) ? row.source : null;
}

/** Returns `true` when `value` is `null`, `undefined`, or `""`. */
export function isEmptyCellValue(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}
