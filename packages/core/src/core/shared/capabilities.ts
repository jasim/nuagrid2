// Capabilities replace kind-checking in the interaction layer.
//
// Keyboard navigation, cursor movement, row selection, editing, expansion,
// cell activation, and range math never branch on `RowKind` directly. They read
// a `RowCapabilities` record derived from the kind via `capabilitiesFor(kind)`,
// where every field directly answers one concrete behavioral question.
//
// `RowCapabilities` defines the structural ceiling for a row kind — the
// maximum that kind is allowed to do. Instance-level state, level
// configuration, and column metadata can narrow capabilities for a specific
// row or cell, but can never widen them.
//
// `CAPABILITIES_BY_KIND` is a total map (`Record<RowKind, RowCapabilities>`),
// guaranteeing compile-time exhaustiveness whenever a kind is added or changed.

import type { RowKind } from "./row-kind";
import type { CellEditGesture } from "./schema";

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
   * How the row can be expanded or collapsed.
   * Grid-owned disclosure controls are governed exclusively by this axis, never by `canActivateCells`.
   * - "toggle": expands/collapses, when it has children, via its disclosure control, by Enter or Space with the cursor on the cell that draws the control, or by ArrowRight/ArrowLeft in row-list mode.
   * - "row": pressing Enter or Space anywhere on the row (in cell-grid or row-list mode), or clicking its disclosure control, toggles expansion.
   * - "none": cannot expand.
   */
  readonly expansion: "none" | "toggle" | "row";

  /**
   * Whether numeric cells on this row participate in range sums.
   * False for aggregate/rollup, summary, and chrome rows to prevent double-counting.
   */
  readonly isSummable: boolean;

  /**
   * Whether a column's `activation` (such as a link or a button) runs on this row's cells.
   * Does NOT gate grid-owned disclosure controls (which follow `expansion`).
   * False on computed-record rows so clicks/Enter fall through to row activation, and false on non-record rows.
   */
  readonly canActivateCells: boolean;
};

const CAPABILITIES_BY_KIND: Readonly<Record<RowKind, RowCapabilities>> = {
  record: {
    cursor: "cellAndRow",
    isSelectable: true,
    editing: "source",
    expansion: "toggle",
    isSummable: true,
    canActivateCells: true,
  },
  draft: {
    cursor: "cellAndRow",
    isSelectable: true,
    editing: "draft",
    expansion: "none",
    isSummable: true,
    canActivateCells: true,
  },
  "computed-record": {
    cursor: "cellAndRow",
    isSelectable: true,
    editing: "none",
    expansion: "toggle",
    isSummable: false,
    canActivateCells: false,
  },
  "group-header": {
    cursor: "cellAndRow",
    isSelectable: false,
    editing: "none",
    expansion: "row",
    isSummable: false,
    canActivateCells: false,
  },
  summary: {
    cursor: "cell",
    isSelectable: false,
    editing: "none",
    expansion: "none",
    isSummable: false,
    canActivateCells: false,
  },
  chrome: {
    cursor: "none",
    isSelectable: false,
    editing: "none",
    expansion: "none",
    isSummable: false,
    canActivateCells: false,
  },
};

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
 * Whether the user can edit the cell of a row of `rowKind` in `column`, in a
 * level that the data source can write or not (`canWriteLevel`). The one
 * statement of the rule. A write that waits or failed on the cell is no
 * condition: it is edited over. A row that is being saved as a whole
 * (`isRowBeingSaved`), as a new row or for its remove, is read-only until that is
 * answered.
 */
export function isCellEditable(
  rowKind: RowKind,
  column: { readonly edit?: { readonly startsOn: readonly CellEditGesture[] } },
  canWriteLevel: boolean,
  isRowBeingSaved: boolean,
): boolean {
  return canWriteLevel && column.edit !== undefined && capabilitiesFor(rowKind).editing !== "none" && !isRowBeingSaved;
}

export function capabilitiesOf(row: { readonly kind: RowKind }): RowCapabilities {
  return capabilitiesFor(row.kind);
}

/**
 * Whether row activation (opening a persisted detail view) can fire for a row
 * with `capabilities`. Derived from capabilities as `isSelectable && editing !== "draft"`,
 * so persisted entities (`record` and `computed-record`) activate while unpersisted
 * drafts and non-entity rows do not.
 */
export function canActivateRow(capabilities: RowCapabilities): boolean {
  return capabilities.isSelectable && capabilities.editing !== "draft";
}
