// Column schema, cell renderers, and cell editors.
//
// The base grid owns mechanics only: layout, focus, selection, editing
// lifecycle, data-source coordination, row identity, and pipeline execution.
// The host owns cell UI. A column preset, such as the one in
// ../column-preset, is an adapter built on top of this contract, not a default
// in the base grid.
//
// Two hard rules for renderers:
//   1. Renderers do not read focus, selection, editing, or active-ness.
//      Focus chrome is CellShell's job. The renderer's output is identical
//      across focus flips — React diff produces zero DOM mutations on click;
//      the only cost is one JS function call.
//   2. Renderers that need live store data return a stateful component.
//      The renderer function runs once per Cell re-render, but the component
//      instance subscribes internally and re-renders on its own subscription,
//      independently of the cell.
//
// Cell editors see `CellEditorProps` — the full surface an editor needs.
// Editors are consumer code. While editing, the controller's key handler
// returns early — the editor's focused element decides what Escape/Enter/Tab mean and calls
// commit/cancel. `commit` is async-tolerant; editors that resolve a
// value via fetch call it after their promise settles.
//
// Editor as an overlay inside the cell: the editing cell keeps its content
// and adds a `<CellEditorOverlay/>` after it, which fills the cell's box and
// renders the editor. The cell's `status` flip from "focus" to "editing" is
// the one render that does both, so the browser places the editor wherever
// it places the cell.
//
// `column.edit` declares which gestures can open a supplied editor. Absence
// means the cell cannot enter edit mode. Enter may also be declared by
// `column.activation`: it edits when the focused cell is editable at runtime
// and otherwise runs the activation as that cell's primary action.
// `column.activation` declares which gestures run it. A cell has it
// unless its row is not `canActivateCells` (`cellActivationOf`). Renderers get a narrow
// activation affordance; keyboard and pointer input are owned by the grid.
// Delete and Backspace write `null` into the focused cell, and into the other
// selected cells of its column. Clearing is an edit, so it applies only where
// an editor could open: the column declares `edit` and the row and source
// accept writes. `column.isBackspaceCellClearDisabled` turns this off for a
// column that must not be empty.
// `column.meta` is opaque to the grid — consumers use it for FK targets,
// link configs, or anything else. Domain features built on top of the grid
// (FK chips, link adornments, schema-derived context menu entries) are
// consumer-side: they live outside `grid/`, attach data via `column.meta`,
// and supply `renderCell` / `edit` / context-menu contributors.

import type { ComponentType, ReactNode } from "react";
import type { ColumnFilter } from "../core/filter/column";
import type {
  CellActivation,
  CellEditGesture,
  CellEditorStart,
  CellRenderActivation,
  ColId,
  ColumnAggregate,
  ColumnAlign,
  ColumnGroupBehavior,
  ColumnSortKey,
  CommitTarget,
  ColumnCopy,
  CellWriteState,
  LevelPath,
  LevelGroupingConfig,
  LevelOptions,
  LevelRow,
  LevelTreeConfig,
  ParseResult,
  RowHeaderColumn,
} from "../core/shared";

export {
  DEFAULT_CELL_EDIT_GESTURES,
  canActivationStartOn,
  areGroupsExpandedByDefault,
  areTreeRowsExpandedByDefault,
  cellActivationOf,
  describeCellActivation,
  canEditStartOn,
  type CellActivation,
  type CellActivationActions,
  type CellActivationColumnContext,
  type CellActivationContext,
  type CellActivationDescription,
  type CellActivationGesture,
  type CellActivationState,
  type CellActivationTrigger,
  type CellAvailability,
  type CellEditGesture,
  type CellEditorStart,
  type CellRenderActivation,
  type ColumnAggregate,
  type ColumnAlign,
  type ColumnGroupBehavior,
  type ColumnSortKey,
  type CommitTarget,
  type ColumnCopy,
  type ColumnCopyColumn,
  type LevelGroupingConfig,
  type LevelTreeConfig,
  type NavigationDirection,
  type NonTypedCellEditGesture,
  type ParseResult,
  type RowHeaderColumn,
} from "../core/shared";

/**
 * A cell editor: a React component that receives `CellEditorProps`, and may
 * say how it treats Tab.
 */
export type CellEditor = ComponentType<CellEditorProps> & {
  /**
   * The editor owns Tab and Shift+Tab, as a rich text editor that
   * indents does. The grid then leaves both keys to it, browser default
   * included, and the editor leaves the cell with `commit(value, "next")` or
   * `commit(value, "previous")`; a Tab it does not prevent moves focus as on any
   * page. Without it, Tab and Shift+Tab in the open editor commit and move to
   * the next or previous cell. Set it on the component passed as `editor`,
   * after any `memo` or other wrapping: a wrapper does not carry it.
   */
  readonly isTabOwner?: boolean;
};

export type CellEditBehavior = {
  readonly editor: CellEditor;
  readonly startsOn: readonly CellEditGesture[];
  /**
   * Turns text into the value this column stores, for text that arrives
   * without an editor, such as a value pasted from a spreadsheet. For
   * example, a numeric column turns "1,250" into `{ ok: true, value: 1250 }`.
   * Paste skips a cell whose text returns `{ ok: false }`. Pasted text is
   * stored as-is when this is omitted.
   */
  readonly parseText?: (text: string, context: CellTextContext) => ParseResult;
};

/** The cell a piece of text is parsed for. Editor props also satisfy it. */
export type CellTextContext = {
  readonly row: LevelRow;
  readonly column: ColumnSchema;
  readonly path: LevelPath;
};

export type CellRenderProps = {
  /** What the cell shows: the value written to it while that is not saved. */
  readonly value: unknown;
  /** Whether that value is being saved, or was not saved, and why. Undefined for the row's own value. */
  readonly writeState: CellWriteState | undefined;
  /** Names the write for the runtime's `retryWrite` and `cancelWrite`. */
  readonly writeId: number | undefined;
  readonly row: LevelRow;
  readonly column: ColumnSchema;
  readonly path: LevelPath;
  /** Whether this cell is also the data-backed row-selection header. */
  readonly isRowHeader?: boolean;
  readonly activation: CellRenderActivation | null;
};

export type CellEditorProps = {
  readonly editStart: CellEditorStart;
  readonly value: unknown;
  readonly row: LevelRow;
  readonly column: ColumnSchema;
  readonly path: LevelPath;
  // `commit`, `cancel`, `setValue` and `clearValue` act on the edit this
  // editor was opened for. Once that edit has ended (closed, replaced by
  // another edit, or dropped because the runtime was disposed), they do
  // nothing, so an editor may call them late, from a timer or a promise.
  // `target` tells the controller where focus should land after the write
  // (next/previous/down/stay/…). Editors omit it for "stay" semantics; Enter
  // passes "down".
  readonly commit: (newValue: unknown, target?: CommitTarget) => void;
  readonly cancel: () => void;
  // Reports the value the editor would commit now. The grid closes an edit
  // on its own on Tab and Shift+Tab (then moves to the next or previous
  // cell), when the cell cursor moves off the edit, when the edited row is
  // collapsed or filtered out of view, and when the level's presentation or
  // row window changes, which draws the editor's cell anew. It
  // commits the last reported value, or cancels the edit when there is none.
  // An editor that holds a pending value reports it when it mounts and on
  // every change; an editor that commits each choice immediately need not
  // report. Tab is not a close for an editor that sets
  // `CellEditor.isTabOwner`.
  readonly setValue: (pendingValue: unknown) => void;
  // Withdraws the reported value: the editor holds nothing to commit now,
  // so a grid-initiated close cancels the edit.
  readonly clearValue: () => void;
};

export type ColumnCopyBehavior = (context: {
  readonly path: LevelPath;
  readonly column: ColumnSchema;
  readonly rows: readonly LevelRow[];
}) => ColumnCopy | Promise<ColumnCopy>;

export type ColumnSchema = {
  readonly id: ColId;
  readonly name: string;
  readonly renderCell: (props: CellRenderProps) => ReactNode;
  // The cell aligns whatever `renderCell` returns, so content wrapped in a
  // link or a custom renderer keeps the column's alignment. Left if unset.
  readonly align?: ColumnAlign;
  // How a sort orders this column's values. A sort on the column needs
  // `compare` or `sortKeys`.
  readonly compare?: (a: unknown, b: unknown) => number;
  // The row fields a sort on this column orders by, in priority order, each
  // with its own comparison. Both follow the sort's direction. A field may
  // be one no column shows, such as a hidden sequence that orders rows of
  // the same date. List at least one key. Without it, a sort orders by
  // this column's own value with `compare`.
  readonly sortKeys?: readonly ColumnSortKey[];
  readonly edit?: CellEditBehavior;
  readonly isBackspaceCellClearDisabled?: true;
  readonly activation?: CellActivation;
  /**
   * True when this column's cells render the row's details expansion control,
   * so pressing Space or Enter on a cell in this column toggles detail rows.
   * Set automatically by `withDetailsExpansionControl`.
   */
  readonly hasDetailsExpansionControl?: boolean;
  readonly copy?: ColumnCopyBehavior;
  readonly meta?: unknown;
  /**
   * Whether a level that can group may be grouped by this column. Default:
   * true. Column presets set it per kind.
   */
  readonly isGroupable?: boolean;
  /** How rows group by this column. */
  readonly group?: ColumnGroupBehavior;
  /**
   * How a group row summarizes this column, computed by the source from the
   * group's rows. The group row shows the result with the column's own
   * `renderCell`. Omitted: the group row's cell is empty.
   */
  readonly aggregate?: ColumnAggregate;
  /**
   * How the column is filtered: its filter type, operators and values
   * (`@nuagrid/grid/filter`). Column presets set it by kind. Omitted: the
   * column takes no filter conditions and search does not read it.
   */
  readonly filter?: ColumnFilter;
};

// Level/grid schema — static shape of a grid, separate from data.
//
// `GridSchema` is produced once by the host and passed to `createGridRuntime`.
// It declares which levels exist and how they connect by name. It does NOT
// describe paths — a path comes from the data, as rows open the levels under them.
export type LevelSchema = {
  readonly name: string;
  readonly columns: readonly ColumnSchema[];
  readonly rowHeaderColumn: RowHeaderColumn;
  readonly options: LevelOptions;
  // Names of child levels that hang off rows of this level. Order = render
  // order. A leaf level declares no children.
  readonly childLevels: readonly string[];
  /**
   * Same-level parent/child rows. A tree level declares no `childLevels`, so
   * a row's expand control has one meaning.
   */
  readonly tree?: LevelTreeConfig;
  /**
   * How group rows behave when the level's source groups its rows. Which
   * rows' child levels start expanded is `GridRuntimeOptions.areDetailsExpandedByDefault`.
   */
  readonly grouping?: LevelGroupingConfig;
  /**
   * Columns frozen at the start of the level, counted after the row-header
   * column. Frozen columns, and the row-header column with them, stay in
   * view while the rest scroll sideways (`position: sticky` cells with an
   * opaque background). `0` freezes only the row-header column. Omitted, no
   * column is frozen, except under virtualization, where the row-header
   * column always is. Tabular presentation only.
   */
  readonly frozenColumnCount?: number;
  /**
   * Facts about a persisted entity row for styling it by its data. Each
   * returned key is rendered on the row element as `data-app-<key>`; an
   * `undefined` value renders nothing. Non-entity and draft rows are not
   * passed. A key uses lowercase letters, digits and hyphens; any other key
   * throws.
   *
   * Example: `getRowAttributes: (row) => ({ status: String(row.values.status) })`
   * with the CSS selector `[data-grid-part="row"][data-app-status="overdue"]`.
   */
  readonly getRowAttributes?: (
    row: Extract<LevelRow, { kind: "record" | "computed-record" }>,
  ) => Readonly<Record<string, string | undefined>>;
};

export type GridSchema = {
  readonly levels: Readonly<Record<string, LevelSchema>>;
  readonly rootLevelName: string;
};
