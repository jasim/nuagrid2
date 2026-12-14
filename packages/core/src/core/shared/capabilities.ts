// Capabilities replace kind-checking in the interaction layer.
//
// Keyboard navigation, cursor movement, row selection, editing, expansion,
// column actions, and range math never branch on `RowKind` directly. They read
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
   * - "cell-and-row": accepts both the cell cursor and the row cursor.
   * - "cell": accepts the cell cursor (for inspection & copy), skipped by the row cursor.
   * - "none": skipped by all cursor navigation.
   */
  readonly cursor: "none" | "cell" | "cell-and-row";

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
   * Grid-owned disclosure controls are governed exclusively by this axis, never by `cellActions`.
   * - "toggle": expands/collapses via its disclosure control (or ArrowRight/ArrowLeft in row-list mode) when it has children.
   * - "row": pressing Enter or Space anywhere on the row (in cell-grid or row-list mode), or clicking its disclosure control, toggles expansion.
   * - "none": cannot expand.
   */
  readonly expandable: "none" | "toggle" | "row";

  /**
   * Whether numeric cells on this row participate in range sums.
   * False for aggregate/rollup, summary, and chrome rows to prevent double-counting.
   */
  readonly summable: boolean;

  /**
   * Whether column-level user cell actions (such as links or buttons defined on a column)
   * run on this row. Does NOT gate grid-owned disclosure controls (which follow `expandable`).
   * False on computed-record rows so clicks/Enter fall through to row activation, and false on non-record rows.
   */
  readonly cellActions: boolean;
};

const CAPABILITIES_BY_KIND: Readonly<Record<RowKind, RowCapabilities>> = {
  record: {
    cursor: "cell-and-row",
    selectable: true,
    editing: "source",
    expandable: "toggle",
    summable: true,
    cellActions: true,
  },
  draft: {
    cursor: "cell-and-row",
    selectable: true,
    editing: "draft",
    expandable: "none",
    summable: true,
    cellActions: true,
  },
  "computed-record": {
    cursor: "cell-and-row",
    selectable: true,
    editing: "none",
    expandable: "toggle",
    summable: false,
    cellActions: false,
  },
  "group-header": {
    cursor: "cell-and-row",
    selectable: false,
    editing: "none",
    expandable: "row",
    summable: false,
    cellActions: false,
  },
  summary: {
    cursor: "cell",
    selectable: false,
    editing: "none",
    expandable: "none",
    summable: false,
    cellActions: false,
  },
  chrome: {
    cursor: "none",
    selectable: false,
    editing: "none",
    expandable: "none",
    summable: false,
    cellActions: false,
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
