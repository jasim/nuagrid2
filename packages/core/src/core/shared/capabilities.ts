// Row capability table replacing direct `RowKind` branching in interaction code.
//
// Keyboard navigation, cursor movement, selection, editing, expansion, cell
// activation, and range math call `capabilitiesFor(kind)` and check concrete
// capability fields instead of switching on `RowKind`.
//
// `RowCapabilities` sets the upper bound for each `RowKind`. Instance state,
// level configuration, and column metadata can narrow capabilities for a
// specific row or cell, and never widen them. `CAPABILITIES_BY_KIND` is a
// total `Record<RowKind, RowCapabilities>`, so adding or changing a `RowKind`
// requires updating this table at compile time.

import type { LevelRow } from "./level-row";
import type { RowKind } from "./row-kind";
import type { ColumnAggregate } from "./schema";

// ============================================================================
// Types
// ============================================================================

export type RowCapabilities = {
  /**
   * Which cursors may land on the row.
   * - "cellAndRow": accepts both the cell cursor and the row cursor.
   * - "cell": accepts the cell cursor (for inspection & copy), skipped by the row cursor.
   * - "none": skipped by all cursor navigation.
   */
  readonly cursor: "none" | "cell" | "cellAndRow";

  /**
   * Whether the row can join row selection and be targeted by row-level operations.
   */
  readonly isSelectable: boolean;

  /**
   * Whether cells on this row can be edited, and where edits write.
   * - "source": writes to the persisted data source.
   * - "draft": writes to the local unsaved draft.
   * - "none": read-only.
   */
  readonly editing: "none" | "source" | "draft";

  /**
   * How the row can be expanded or collapsed (governs grid disclosure controls,
   * independent of `canActivateCells`):
   * - `"toggle"`: expands or collapses when it has child rows or detail levels
   *   via its disclosure control, Space on a cell with `hasExpansionControl`,
   *   Enter there when Enter does not edit the cell and the cell has no action,
   *   or ArrowRight/ArrowLeft in row-cursor mode.
   * - `"row"`: expands or collapses via Enter or Space anywhere on the row (in
   *   cell or row mode) or by clicking its disclosure control.
   * - `"none"`: cannot expand.
   */
  readonly expansion: "none" | "toggle" | "row";

  /**
   * How a number in one of the row's cells takes part in a sum.
   * - "own": it is the row's own value. In a column that `isRolledUp` it already includes the rows under it.
   * - "aggregate": it is the column's `aggregate` of the rows under it, so it counts only where that is `"sum"`.
   * - "none": it stands beside the rows, as a total at the end does, and no sum counts it.
   */
  readonly summing: "none" | "own" | "aggregate";

  /**
   * Whether Enter and Space can run a column's `activation` on this row's cells
   * (`false` on group-header, summary, and static rows). Does not gate a press on
   * a link that the host draws, which is the browser's, or disclosure controls,
   * which follow `expansion`.
   */
  readonly canActivateCells: boolean;
};

// ============================================================================
// Reads
// ============================================================================

/**
 * Total mapping from `RowKind` to its structural `RowCapabilities` ceiling.
 */
export function capabilitiesFor(kind: RowKind): RowCapabilities {
  if (!Object.hasOwn(CAPABILITIES_BY_KIND, kind)) {
    throw new Error(`capabilitiesFor: unhandled kind ${String(kind)}`);
  }
  return CAPABILITIES_BY_KIND[kind];
}

/**
 * Returns true if a row of `kind` can hold a cell cursor (`"cell"`) or a
 * whole-row cursor (`"row"`). Cursor commands, row-removal relocation, and
 * keyboard search (`ListedRows.nearestCursorRowId`) all check this rule.
 *
 * Relocating onto a parent (master) row or a collapsed row does not need to
 * check this function, because any row kind that can be expanded (`expansion`
 * other than `"none"`) supports both cell and row cursors (`"cellAndRow"`).
 * `capabilities.test.ts` enforces that invariant.
 */
export function canHoldCursor(kind: RowKind, at: "row" | "cell"): boolean {
  const holds = capabilitiesFor(kind).cursor;
  return at === "cell" ? holds !== "none" : holds === "cellAndRow";
}

/**
 * Authoritative rule for whether a user can edit the cell of `row` in `column`.
 * Requires a writable level (`canWriteLevel`), an editor on `column`, a row kind
 * that can be edited, and that the row is not currently being saved as an insert
 * or removal (`isRowBeingSaved`). A pending or failed cell write does not block
 * editing because a new edit replaces it.
 *
 * The column's own `canEdit` is asked last, so it can lock a cell of a row and
 * never open one. A host's `writeCells` does not ask this rule.
 */
export function isCellEditable(
  row: LevelRow,
  column: { readonly edit?: { readonly canEdit?: (row: LevelRow) => boolean } },
  canWriteLevel: boolean,
  isRowBeingSaved: boolean,
): boolean {
  return (
    canWriteLevel &&
    column.edit !== undefined &&
    capabilitiesFor(row.kind).editing !== "none" &&
    !isRowBeingSaved &&
    (column.edit.canEdit?.(row) ?? true)
  );
}

/**
 * Authoritative rule for how the sum of a range counts the value of a row of
 * `kind` in `column`.
 * - `"own"`: the value is counted.
 * - `"total"`: the value is counted, and it already includes the rows under it, so
 *   the sum passes over those rows. It is a row's value in a column that
 *   `isRolledUp`, or a heading's where the column's `aggregate` is `"sum"`.
 * - `"none"`: the value is not counted. A heading that shows an average has no
 *   place in a sum, and a total at the end repeats the rows above it.
 */
export function summingOfCell(
  kind: RowKind,
  column: { readonly isRolledUp?: boolean; readonly aggregate?: ColumnAggregate },
): "none" | "own" | "total" {
  const { summing } = capabilitiesFor(kind);
  if (summing === "none") return "none";
  if (summing === "aggregate") return column.aggregate === "sum" ? "total" : "none";
  return column.isRolledUp ? "total" : "own";
}

/**
 * Whether row activation (opening a persisted detail view) can fire for a row
 * with `capabilities`. Derived from capabilities as `isSelectable && editing !== "draft"`,
 * so persisted entities (`record`) activate while unpersisted drafts and
 * non-entity rows do not.
 */
export function canActivateRow(capabilities: RowCapabilities): boolean {
  return capabilities.isSelectable && capabilities.editing !== "draft";
}

// ============================================================================
// Internal
// ============================================================================

const CAPABILITIES_BY_KIND: Readonly<Record<RowKind, RowCapabilities>> = {
  record: {
    cursor: "cellAndRow",
    isSelectable: true,
    editing: "source",
    expansion: "toggle",
    summing: "own",
    canActivateCells: true,
  },
  draft: {
    cursor: "cellAndRow",
    isSelectable: true,
    editing: "draft",
    expansion: "none",
    summing: "own",
    canActivateCells: true,
  },
  "group-header": {
    cursor: "cellAndRow",
    isSelectable: false,
    editing: "none",
    expansion: "row",
    summing: "aggregate",
    canActivateCells: false,
  },
  summary: {
    cursor: "cell",
    isSelectable: false,
    editing: "none",
    expansion: "none",
    summing: "none",
    canActivateCells: false,
  },
  static: {
    cursor: "none",
    isSelectable: false,
    editing: "none",
    expansion: "none",
    summing: "none",
    canActivateCells: false,
  },
};
