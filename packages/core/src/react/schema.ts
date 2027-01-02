// Column schema, cell renderers, and cell editors.
//
// The base grid owns mechanics only: layout, focus, selection, editing
// lifecycle, data-source coordination, row identity, and pipeline execution.
// The host owns cell UI. A column preset, such as the one in
// ../column-preset, is an adapter built on top of this contract, not a default
// in the base grid.
//
// Two hard rules for renderers:
//   1. Renderers do not read the cursor, focus or whether the cell is edited.
//      Its chrome is the cell's, drawn by CSS from the cell's attributes, so a
//      renderer's output is the same wherever the cursor is.
//   2. Renderers that need live store data return a stateful component.
//      The renderer function runs once per cell re-render, but the component
//      instance subscribes internally and re-renders on its own subscription,
//      independently of the cell.
//
// A cell editor sees `CellEditorProps`, the full surface it needs, and is host
// code. The grid opens it, focuses it, and ends its edit on Tab, on a move of the
// cursor and when focus leaves it. What every other key means is the editor's to
// say: it calls `commit` for Enter and `cancel` for Escape.
//
// While its cell is edited an editor is drawn over the cell's content
// (`CellEditorOverlay`), so the browser places it wherever it places the cell.
//
// `column.edit` declares which gestures open the editor. Without it no cell of
// the column can be edited. A cell of a column that has it still cannot be where
// its row or its data source takes no writes, or where `edit.canEdit` says no.
// `column.meta` is opaque to the grid — consumers use it for FK targets,
// link configs, or anything else. Domain features built on top of the grid
// (FK chips, link adornments, schema-derived context menu entries) are
// consumer-side: they live outside `grid/`, attach data via `column.meta`,
// and supply `renderCell` / `edit` / context-menu contributors.

import type { ComponentType, ReactNode } from "react";
import type { ColumnFilter } from "../core/filter";
import type {
  CellActivation,
  CellEditGesture,
  CellEditorStart,
  ColId,
  ColumnAggregate,
  ColumnAlign,
  ColumnGroupBehavior,
  ColumnSortKey,
  CommitTarget,
  ColumnCopy,
  CellWriteState,
  LevelPath,
  LevelOptions,
  LevelRow,
  ParseResult,
} from "../core/shared";

export {
  DEFAULT_CELL_EDIT_GESTURES,
  type CellActivation,
  type CellActivationContext,
  type CellEditGesture,
  type CellEditorStart,
  type ColumnAggregate,
  type ColumnAlign,
  type ColumnGroupBehavior,
  type ColumnSortKey,
  type CommitTarget,
  type ColumnCopy,
  type NavigationDirection,
  type NonTypedCellEditGesture,
  type ParseResult,
} from "../core/shared";

/** A cell editor: a React component that is mounted for one edit of one cell. */
export type CellEditor = ComponentType<CellEditorProps>;

export type CellEditBehavior = {
  readonly editor: CellEditor;
  readonly startsOn: readonly CellEditGesture[];
  /**
   * Whether the browser types the character that opened the editor into the
   * editor's input, in place of giving it to the editor as `editStart.typedSeed`.
   * It is for an input that a script cannot give one character, such as
   * `<input type="date">`, and for one that must see the character typed, such as
   * a combobox that highlights the first match when its text changes. The editor
   * must focus that input when it mounts.
   */
  readonly isOpeningKeyLeftToBrowser?: true;
  /**
   * Whether the user can edit this column's cell on `row`. For example, the
   * amount of a posted entry is final, so its `canEdit` is
   * `(row) => !row.values.isPosted`. It may read the row and nothing else,
   * because the grid asks again only when the row changes. Omitted: on every row.
   *
   * It is asked for new rows too. The blank row has no values yet, so a condition
   * that needs one should also allow `row.kind === "draft"`.
   *
   * It can only lock a cell. One that the grid does not let the user edit, such
   * as a cell of a total, stays read-only. A `writeCells` command of the host
   * writes to a locked cell all the same.
   */
  readonly canEdit?: (row: LevelRow) => boolean;
  /**
   * Turns text into the value this column stores, for text that arrives
   * without an editor, such as a value pasted from a spreadsheet. For
   * example, a numeric column turns "1,250" into `{ ok: true, value: 1250 }`.
   * Paste skips a cell whose text returns `{ ok: false }`. Pasted text is
   * stored as-is when this is omitted. A column that must ask a server, such as
   * for the account with the pasted name, returns a promise, and nothing of the
   * paste is written until every cell of it has its answer.
   */
  readonly parseText?: (text: string, context: CellTextContext) => ParseResult | Promise<ParseResult>;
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
};

export type CellEditorProps = {
  readonly editStart: CellEditorStart;
  readonly value: unknown;
  readonly row: LevelRow;
  readonly column: ColumnSchema;
  readonly path: LevelPath;
  // `commit`, `cancel`, `setValue`, `clearValue` and `setUnparsed` act on the
  // edit this editor was opened for. Once that edit has ended they do nothing, so
  // an editor may call them late, from a promise.
  // `target` says where the cursor goes once the edit is saved. Without it the
  // cursor stays on the cell; Enter passes "down".
  // `commit` is refused while the last report is `setUnparsed`: an editor that
  // said so reports the value the user then chooses before it commits that.
  readonly commit: (newValue: unknown, target?: CommitTarget) => void;
  readonly cancel: () => void;
  // Reports the value the editor would save now. The grid ends the edit itself on
  // Tab and Shift+Tab, when the cursor moves to another cell, when focus goes
  // elsewhere on the page, and when the edited row leaves the rows shown. It then
  // saves the value reported last, or writes nothing when there is none. So an
  // editor reports on every change, and an editor whose user has changed nothing
  // reports nothing.
  readonly setValue: (pendingValue: unknown) => void;
  // Withdraws what was reported: the editor holds nothing to save.
  readonly clearValue: () => void;
  // Says that the editor holds text its column cannot parse. The grid does not
  // save such an edit and refuses the move that would, so the editor stays open
  // with its text until it is mended or cancelled.
  readonly setUnparsed: () => void;
};

/**
 * Where a cell's content sits in a row that another cell makes taller: in the
 * middle, or beside the first line of a long text. A column's own comes first,
 * then its level's, then the grid's, which is `center` if unset. A level under a
 * row takes the grid's, not that of the level above it.
 *
 * `top` costs one more element in each cell that shows only text.
 */
export type VerticalAlign = "center" | "top";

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
  /** Where the column's cells place their content in a tall row. Its level's `verticalAlign` if unset. */
  readonly verticalAlign?: VerticalAlign;
  /**
   * Whether a press on the column's header sorts the level by it. The header then
   * shows the direction the level is sorted in. Default: false. The data source does
   * the sorting, so set it only where that can sort by the column. A query that the
   * host sets may sort by any column.
   */
  readonly isSortable?: boolean;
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
  /**
   * Where the column stands on a card (`presentation="cards"`). `"title"` is the start of the first
   * line, where the value names the row and has no column name before it. `"corner"` is the end of that line, for
   * one short value beside the title, such as the id or the amount. Any other column has
   * a line of its own below. Give each to one column of a level at most.
   *
   * In a table the title stays in view while the other columns scroll sideways, so that a person sees
   * which row a value is of. One whose smallest width is more than 420 px scrolls with them.
   */
  readonly cardPlace?: "title" | "corner";
  readonly isBackspaceCellClearDisabled?: true;
  /**
   * The action of the column's cells, such as opening the customer that a cell
   * names. Enter runs it on a cell that Enter does not edit, and Space on any cell
   * of a column without the expansion control. A press does not: a link that
   * `renderCell` draws is the browser's.
   */
  readonly activation?: CellActivation;
  /**
   * True when this column's cells render the row's expansion control, so
   * pressing Space on a cell in this column expands or collapses the rows under
   * the row, or its detail levels where it has none, and so does Enter unless the
   * cell can be edited or has an action. Space there is never typed text, also on
   * a row with nothing to expand.
   * Set automatically by `addExpansionControl`.
   */
  readonly hasExpansionControl?: boolean;
  readonly copy?: ColumnCopyBehavior;
  readonly meta?: unknown;
  /**
   * Whether a host is to offer this column to group by. The grid and
   * `layOutByGroups` do not read it. Default: true. Column presets set it by kind.
   */
  readonly isGroupable?: boolean;
  /** How rows group by this column, for `layOutByGroups`. */
  readonly group?: ColumnGroupBehavior;
  /**
   * How this column is totalled: by `layOutByGroups` over the rows of a group,
   * for its heading, and by `appendTotalRow` over the rows of a level, for the
   * total below them. Both show the result with the column's own `renderCell`.
   * Omitted, their cell is empty and `renderCell` is not called for it. Where it is
   * `"sum"`, the sum of the highlighted cells counts a heading in place of its rows.
   */
  readonly aggregate?: ColumnAggregate;
  /**
   * Whether a row's value in this column already includes the values of the rows
   * under it in the same level, as the hours of a parent task that are the sum of
   * the tasks under it. The sum of the highlighted cells then counts such a value
   * and passes over the rows under it, and `appendTotalRow` leaves it out, so that
   * both count every task once. Omitted: every row's value is its own.
   *
   * It locks nothing. Where the user may not type over a parent's value, lock the
   * cell with `edit.canEdit`.
   *
   * A value of rows elsewhere, such as an order's total of its lines in a detail
   * level, is not rolled up, because the totals of several orders do add up.
   */
  readonly isRolledUp?: boolean;
  /**
   * How the column is filtered: its filter type, operators and values. Column
   * presets set it by kind. Omitted: the column takes no filter conditions and
   * search does not read it.
   */
  readonly filter?: ColumnFilter;
};

/**
 * Draws the control at the start of each row that the user presses to select the row. The
 * grid takes the press, anywhere in the cell, so the control needs no handler and only shows
 * what is selected. Give a button or an input in it `tabIndex={-1}`, because the grid is one
 * tab stop.
 */
export type RowSelector = {
  /** Drawn in each row that can be selected. */
  readonly renderInRow: (row: RowSelectorProps) => ReactNode;
  /** Drawn in the header, where a press selects every row of the level, or deselects them when all are selected. Omitted: nothing. It is not drawn in a grid of `rowSelection: "single"`. */
  readonly renderInHeader?: (level: LevelSelectorProps) => ReactNode;
};

export type RowSelectorProps = { readonly row: LevelRow; readonly isSelected: boolean };

/** `selected` is how many of the level's listed rows are, of those that can be. */
export type LevelSelectorProps = { readonly path: LevelPath; readonly selected: "none" | "some" | "all" };

// Level/grid schema — static shape of a grid, separate from data.
//
// `GridSchema` is produced once by the host and passed to `createGridRuntime`.
// It declares which levels exist and how they connect by name. It does NOT
// describe paths — a path comes from the data, as rows open the levels under them.
export type LevelSchema = {
  /** The level's key in `GridSchema.levels`. */
  readonly name: string;
  /**
   * What the user reads for the level: over the rows under a row, while they load or
   * when they failed to, on the level's pager and in the list of failed saves.
   * Omitted: `name` with a capital letter.
   */
  readonly label?: string;
  /**
   * Draws what stands after the heading over the rows under a row, such as a link that
   * opens them as a page of their own, or the filters that they are listed by. `path` says which row they are under
   * (`pathEdgesOf`). The user comes to a link or a button in it by Tab, and
   * the keys pressed there are not the grid's. The root level has no heading, so it draws none.
   */
  readonly renderLabelLink?: (level: { readonly path: LevelPath }) => ReactNode;
  readonly columns: readonly ColumnSchema[];
  /**
   * What stands at the start of each row, and of the header, for the user to press to
   * select rows: `rowCheckboxes`, or a control of your own. Omitted: nothing. The rows can
   * be selected by key and with Ctrl or Cmd and a press all the same, unless
   * `options.areRowsSelectable` is `false`, which also leaves this out.
   */
  readonly rowSelector?: RowSelector;
  readonly options: LevelOptions;
  /** Where cells place their content in a tall row, for columns that do not say. The grid's `verticalAlign` if unset. */
  readonly verticalAlign?: VerticalAlign;
  // Names of child levels that hang off rows of this level. Order = render
  // order. A leaf level declares no children.
  readonly childLevels: readonly string[];
};

export type GridSchema = {
  readonly levels: Readonly<Record<string, LevelSchema>>;
  readonly rootLevelName: string;
  /** Where cells place their content in a tall row, for levels and columns that do not say. `center` if unset. */
  readonly verticalAlign?: VerticalAlign;
};

/** Where the cells of `column` place their content in a tall row: the nearest setting of the column, its level and the grid. */
export function verticalAlignOf(schema: GridSchema, level: LevelSchema, column: ColumnSchema): VerticalAlign {
  return column.verticalAlign ?? level.verticalAlign ?? schema.verticalAlign ?? "center";
}

/** What is drawn at the start of the rows of `level`, or undefined when there is nothing or none of them can be selected. */
export function rowSelectorOf({ rowSelector, options }: LevelSchema): RowSelector | undefined {
  return (options.areRowsSelectable ?? true) ? rowSelector : undefined;
}

/**
 * Whether a column of `level` draws the expansion control. Its rows can then be
 * expanded and collapsed, which is what the ARIA role `treegrid` says, and only in a
 * `treegrid` may a row have an `aria-level`.
 */
export function hasExpansionControl(level: LevelSchema): boolean {
  return level.columns.some((column) => column.hasExpansionControl);
}
