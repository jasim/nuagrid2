import type { ReactNode } from "react";
import type {
  CellActivation,
  CellEditBehavior,
  CellEditGesture,
  CellEditor,
  CellTextContext,
  ParseResult,
  CellRenderProps,
  ColumnAggregate,
  ColumnAlign,
  ColumnGroupBehavior,
  ColumnSchema,
  ColumnCopyBehavior,
  VerticalAlign,
} from "../react/schema";
import type { CellCoordinate, ColId, LevelPath, LevelRow, RowKey, RowNode } from "../core/shared";
import type { LookupSource, LookupEntry, SearchLookup, ValueLookup } from "../lookup";
import type { ColumnPreset } from "./preset";
import type { ColumnSizingOptions } from "./column-sizing";
import type { FilterOperator, FilterType, LevelFilter } from "../core/filter/model";
import type { LookupKeyType } from "../core/filter/column";

// Narrow placeholders until core/data-sources and core/pipeline are ported.
type SortDescriptor = { readonly colId: ColId; readonly direction: "ascending" | "descending" };
type GridChromeContext = { readonly path: LevelPath; readonly levelName: string };
type LevelSnapshot = unknown;
type SourceLoadResult = unknown;

export type BuiltInColumnPresetKind =
  | "identifier"
  | "text"
  | "number"
  | "currency"
  | "percentage"
  | "date"
  | "timestamp"
  | "boolean"
  | "select"
  | "lookupValue"
  | "foreignKey";

export type ColumnPresetKind = BuiltInColumnPresetKind | (string & {});

/**
 * How wide a column may be: a named width, or limits in pixels. A column is as
 * wide as its `maximum` (or `ideal`, without a `maximum`) when there is room, and
 * shrinks towards its `minimum`, 0 when left out, when there is not. With neither
 * `maximum` nor `ideal` it fills the space left. `{ minimum: n, maximum: n }` is a fixed
 * width.
 */
export type ColumnWidth =
  | "compact"
  | "fill"
  | "numeric"
  | "date"
  | "timestamp"
  | "select"
  | "foreignKey"
  | { minimum?: number; ideal?: number; maximum?: number };

export type NamedColumnWidth = Extract<ColumnWidth, string>;

/**
 * Pixel floors for the named widths, keyed by name. The named tracks are
 * sized for a 12px monospace digit; an app that sets its data in a larger
 * face raises the floors it needs (`numeric` covers number, currency and
 * percentage columns). A floor above a named width's ceiling lifts the
 * ceiling with it.
 */
export type ColumnWidthMinimums = Partial<Record<NamedColumnWidth, number>>;

export type NumberColorRule = "positive" | "negative" | "signed";
export type ZeroDisplay = "blank" | "dot";
export type { ColumnAlign };

export type SelectOption = {
  value: unknown;
  label: string;
};

export type GridLevelCommands = {
  setSort?: (sort: readonly SortDescriptor[] | undefined) => Promise<SourceLoadResult>;
  setFilter?: (filter: LevelFilter | undefined) => Promise<SourceLoadResult>;
  /**
   * Groups the level by columns, outermost first; `[]` or `undefined`
   * ungroups. Present only when the level's source can group.
   */
  setGroupBy?: (groupByColIds: readonly ColId[] | undefined) => Promise<SourceLoadResult>;
  refetch?: () => Promise<SourceLoadResult>;
  createRow: (node: RowNode, rowIndex?: number) => Promise<unknown>;
  removeRow: (rowKey: RowKey) => void | Promise<void>;
  writeCell: (coordinate: CellCoordinate, value: unknown) => void;
  submitDraft: (rowKey: RowKey, rowIndex?: number) => Promise<unknown>;
};

export type HeaderLevelState = {
  path: LevelPath;
  levelName: string;
  columns: readonly ColumnSchema[];
  snapshot: LevelSnapshot;
  sort: readonly SortDescriptor[] | undefined;
  filter: LevelFilter | undefined;
  /** The columns the level is grouped by, outermost first. */
  groupByColIds: readonly ColId[] | undefined;
  canWrite: boolean;
};

export type HeaderColumn<Meta = unknown> = {
  column: ColumnSchema;
  columnIndex: number;
  preset: ColumnPreset | undefined;
  meta: Meta | undefined;
};

export type ColumnHeaderProps<Meta = unknown> = {
  level: HeaderLevelState;
  column: HeaderColumn<Meta>;
  commands: GridLevelCommands;
};

export type ColumnHeaderMenuProps<Meta = unknown> = {
  level: HeaderLevelState;
  column: HeaderColumn<Meta>;
  commands: GridLevelCommands;
  close: () => void;
};

export type FilterBarOptions = {
  /** Draws a search field in the bar. */
  hasSearch?: boolean;
};

export type PresetChromeOptions<Meta = unknown> = {
  columnSizing?: ColumnSizingOptions;
  /**
   * A class for each level's container element, beside the preset's own: a
   * string for every level, or a function of the level that returns one.
   * Style a level through it, for example by setting its `--nua-grid-*`
   * variables; the app's unlayered CSS overrides the preset's.
   */
  levelClassName?: string | ((context: GridChromeContext) => string | undefined);
  /**
   * Draws a filter bar above each level whose source can filter: a chip for
   * every condition, which edits or removes it, and Add filter. `true` gives
   * every such level one; `{ hasSearch: true }` gives every such level one with
   * a search field, which sets the filter's search and keeps its conditions.
   * A function of the level returns either form, or `false` for no bar. Off
   * by default, so the grid shows only its columns and rows.
   */
  filterBar?:
    boolean | FilterBarOptions | ((context: { path: LevelPath; levelName: string }) => boolean | FilterBarOptions);
  /**
   * Replaces the built-in column header menu (sort, filter and grouping
   * items) for every column. Return null for a column with no menu.
   */
  renderColumnHeaderMenu?: (props: ColumnHeaderMenuProps<Meta>) => ReactNode;
  getCommandOverrides?: (level: HeaderLevelState) => Partial<GridLevelCommands>;
  /**
   * The text of a nested level's label, the row above its column headers.
   * Defaults to the level's name with a capital first letter.
   */
  formatLevelLabel?: (context: { path: LevelPath; levelName: string }) => string;
  /**
   * Renders a control after a nested level's label, such as a link that opens
   * the level's rows on a page of their own. Return null to render nothing.
   */
  renderLevelLabelAction?: (context: { path: LevelPath; levelName: string }) => ReactNode;
};

/**
 * Props a column's `renderCell` override receives.
 *
 * `defaultContent` is what the column would have rendered without the
 * override: the preset's own cell, with its formatting and truncation.
 * Return it unchanged to keep the default, wrap it to decorate it (for
 * example in a tooltip), or ignore it to replace the cell outright.
 */
export type PresetCellRenderProps = CellRenderProps & {
  defaultContent: ReactNode;
};

export type ColumnPresetEditOption =
  | "default"
  | "none"
  | {
      editor?: "default" | CellEditor;
      startsOn?: readonly CellEditGesture[];
    };

export type ColumnPresetOptions<Meta = unknown> = {
  kind?: ColumnPresetKind;
  id: ColId;
  name: string;
  align?: ColumnAlign;
  /** Where the cells place their content in a row that another cell makes taller. The level's or grid's if unset. */
  verticalAlign?: VerticalAlign;
  width?: ColumnWidth;
  edit?: ColumnPresetEditOption;
  /**
   * Stops Delete and Backspace from writing `null` into the column's cells,
   * for a column that must not be empty. Without it the keys clear an
   * editable cell.
   */
  isBackspaceCellClearDisabled?: true;
  isSortable?: boolean;
  format?: (value: unknown) => string;
  parse?: (text: string, context: CellTextContext) => ParseResult;
  compare?: (a: unknown, b: unknown) => number;
  renderCell?: (props: PresetCellRenderProps) => ReactNode;
  renderColumnHeader?: (props: ColumnHeaderProps<Meta>) => ReactNode;
  renderColumnHeaderMenu?: (props: ColumnHeaderMenuProps<Meta>) => ReactNode;
  activation?: CellActivation;
  copy?: ColumnCopyBehavior;
  meta?: Meta;
  /**
   * Whether a level that can group may be grouped by this column. Defaults
   * by kind: true for text, select, boolean, lookup, foreign key, date and
   * timestamp columns; false for number, currency, percentage and identifier
   * columns.
   */
  isGroupable?: boolean;
  /**
   * How rows group by this column. Default: the value is the key, and the
   * heading's label is the key as the cell writes it (a choice's label,
   * a lookup's display text, a formatted number). Date and timestamp
   * columns group by day by default; see `groupUnit`.
   */
  group?: ColumnGroupBehavior;
  /**
   * How a heading and a total row total this column
   * (`ColumnSchema.aggregate`). Never on by default: summing a unit price is
   * wrong, so choose it per column.
   */
  aggregate?: ColumnAggregate;
  /**
   * How the column is filtered. Every column is filterable by default, with
   * the filter type its kind gives it: text for text and identifier columns,
   * number for number, currency and percentage, date, timestamp, boolean,
   * select for select columns (their options) and lookup for lookup and
   * foreign-key columns (their lookup). A custom kind has no filter unless `type` is
   * given. `false` removes the column from the header filter items, the
   * condition editor and search.
   */
  filter?: false | ColumnFilterOption;
};

export type ColumnFilterOption = {
  /** Overrides the filter type the kind gives, such as `"number"` for an
   *  identifier column of numeric ids. */
  type?: FilterType;
  /** Narrows the type's operators, in menu order. A new condition starts
   *  with the first. */
  operators?: readonly FilterOperator[];
  /** A lookup column's key type, `"text"` or `"number"`. Reading the
   *  column's filter from a URL needs it. */
  lookupKeyType?: LookupKeyType;
};

/**
 * The calendar unit a date or timestamp column groups by: a timestamp's day
 * is read on the display zone's wall clock (`setDisplayTimeZone`). Group keys
 * read `2024-03-05`, `2024-03`, `2024-Q1` and `2024`.
 */
export type TemporalGroupUnit = "day" | "month" | "quarter" | "year";

export type TemporalColumnOptions<Meta = unknown> = ColumnPresetOptions<Meta> & {
  /** Default `"day"`. Ignored when `group.getKey` is supplied. */
  groupUnit?: TemporalGroupUnit;
};

export type ColumnPresetResolvedEdit = CellEditBehavior | undefined;

export type NumberColumnOptions<Meta = unknown> = ColumnPresetOptions<Meta> & {
  colorRule?: NumberColorRule;
  zeroDisplay?: ZeroDisplay;
  isStrong?: boolean;
};

/**
 * How a text column shows its text.
 *
 * - `"singleLine"`, the default: the cell shows one line, cut off with an
 *   ellipsis, and the editor is a one-line input.
 * - `"multiLine"`: the cell keeps line breaks and clamps the text to a few
 *   lines (`.multiLineTextCell` in column-preset.module.css), and the
 *   editor is a multi-line text area.
 *
 * Text that needs formatting, such as markdown, is shown as plain text;
 * supply `renderCell` to render it.
 */
export type TextColumnDisplay = "singleLine" | "multiLine";

export type TextColumnOptions<Meta = unknown> = ColumnPresetOptions<Meta> & {
  /** How the cell shows the text. Defaults to `"singleLine"`. */
  display?: TextColumnDisplay;
};

export type SelectColumnOptions<Meta = unknown> = ColumnPresetOptions<Meta> & {
  options: readonly (SelectOption | string)[];
};

/**
 * Props of a lookup column's `renderEntry`: the entry to draw, where it is
 * drawn, and what the column would draw without it.
 */
export type LookupEntryRenderProps = {
  entry: LookupEntry;
  /** `"cell"` for the column's cells, `"option"` for the options of the
   *  editor and the filter pickers, `"chip"` for a value in a filter chip. */
  surface: "cell" | "option" | "chip";
  /** Cells and the cell editor are compact. */
  density: "compact" | "regular";
  /** For options: the option of the current value. */
  isSelected?: boolean;
  /** The column's own drawing of the entry: its label. */
  defaultContent: ReactNode;
};

/**
 * Draws a lookup entry in a lookup column's cells, editor options and filter
 * chips. Return
 * `defaultContent` to keep the column's drawing, or wrap it.
 */
export type LookupEntryRenderer = (props: LookupEntryRenderProps) => ReactNode;

export type LookupColumnOptions<Meta = unknown> = ColumnPresetOptions<Meta> & {
  valueLookup: ValueLookup;
  searchLookup?: SearchLookup;
  renderEntry?: LookupEntryRenderer;
  /**
   * The choices the editor offers for one row, when they differ by row,
   * such as a parent column that must leave out the row itself. Cells
   * still read their labels from `valueLookup`.
   */
  getLookupForRow?: (row: LevelRow) => LookupSource | undefined;
};
