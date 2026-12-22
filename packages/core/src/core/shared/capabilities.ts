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
  readonly selectable: boolean;

  /**
   * Whether cells on this row can be edited, and where edits write.
   * - "source": writes to the persisted data source.
   * - "draft": writes to the local unsaved draft.
   * - "none": read-only.
   */
  readonly editing: "none" | "source" | "draft";

  /**
   * How the row can be expanded or collapsed.
   * Grid-owned disclosure controls are governed exclusively by this axis, never by `cellActivatable`.
   * - "toggle": expands/collapses, when it has children, via its disclosure control, by Enter or Space with the cursor on the cell that draws the control, or by ArrowRight/ArrowLeft in row-list mode.
   * - "row": pressing Enter or Space anywhere on the row (in cell-grid or row-list mode), or clicking its disclosure control, toggles expansion.
   * - "none": cannot expand.
   */
  readonly expansion: "none" | "toggle" | "row";

  /**
   * Whether numeric cells on this row participate in range sums.
   * False for aggregate/rollup, summary, and chrome rows to prevent double-counting.
   */
  readonly summable: boolean;

  /**
   * Whether a column's `activation` (such as a link or a button) runs on this row's cells.
   * Does NOT gate grid-owned disclosure controls (which follow `expansion`).
   * False on computed-record rows so clicks/Enter fall through to row activation, and false on non-record rows.
   */
  readonly cellActivatable: boolean;
};

const CAPABILITIES_BY_KIND: Readonly<Record<RowKind, RowCapabilities>> = {
  record: {
    cursor: "cellAndRow",
    selectable: true,
    editing: "source",
    expansion: "toggle",
    summable: true,
    cellActivatable: true,
  },
  draft: {
    cursor: "cellAndRow",
    selectable: true,
    editing: "draft",
    expansion: "none",
    summable: true,
    cellActivatable: true,
  },
  "computed-record": {
    cursor: "cellAndRow",
    selectable: true,
    editing: "none",
    expansion: "toggle",
    summable: false,
    cellActivatable: false,
  },
  "group-header": {
    cursor: "cellAndRow",
    selectable: false,
    editing: "none",
    expansion: "row",
    summable: false,
    cellActivatable: false,
  },
  summary: {
    cursor: "cell",
    selectable: false,
    editing: "none",
    expansion: "none",
    summable: false,
    cellActivatable: false,
  },
  chrome: {
    cursor: "none",
    selectable: false,
    editing: "none",
    expansion: "none",
    summable: false,
    cellActivatable: false,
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
 * Whether a row of `kind` can hold the cursor on one of its cells ("cell"),
 * or on the whole row ("row"). The one statement of the rule: cursor commands,
 * the relocation to a neighbouring row, and the search that moves by key use
 * (`ListedRows.nearestCursorRowId`) ask it.
 *
 * A relocation onto a master row, or onto a collapsed row, does not ask it.
 * That row has details, so its kind's `expansion` is "toggle", and a kind that
 * can have details holds the cursor on a cell and on the whole row
 * ("cellAndRow"). `capabilities.test.ts` fails if a kind breaks that.
 */
export function canHoldCursor(kind: RowKind, at: "row" | "cell"): boolean {
  const holds = capabilitiesFor(kind).cursor;
  return at === "cell" ? holds !== "none" : holds === "cellAndRow";
}

export function capabilitiesOf(row: { readonly kind: RowKind }): RowCapabilities {
  return capabilitiesFor(row.kind);
}

/**
 * Whether row activation (opening a persisted detail view) can fire for a row
 * with `capabilities`. Derived from capabilities as `selectable && editing !== "draft"`,
 * so persisted entities (`record` and `computed-record`) activate while unpersisted
 * drafts and non-entity rows do not.
 */
export function canActivateRow(capabilities: RowCapabilities): boolean {
  return capabilities.selectable && capabilities.editing !== "draft";
}
