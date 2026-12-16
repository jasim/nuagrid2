// Framework-agnostic schema, navigation, editing, activation, grouping and
// tree vocabulary shared between the core modules and the React renderer.
// No React imports here.

import { capabilitiesFor } from "./capabilities";
import type { ColId, Coord, GridPath, RowId } from "./identity";
import type { LevelRow, TreeNode } from "./level-row";

export type NavigationDirection =
  | "up"
  | "down"
  | "left"
  | "right"
  | "next"
  | "prev"
  | "rowStart"
  | "rowEnd"
  | "start"
  | "end"
  | "pageUp"
  | "pageDown";

export type CommitTarget = NavigationDirection | "stay";

export type CellEditGesture = "enter" | "type" | "doubleClick";
export type NonTypedCellEditGesture = Exclude<CellEditGesture, "type">;

export type CellEditorStart =
  | {
      readonly trigger: "type";
      readonly typedSeed: string;
    }
  | {
      readonly trigger: NonTypedCellEditGesture;
    };

export const DEFAULT_CELL_EDIT_GESTURES: readonly CellEditGesture[] = [
  "enter",
  "type",
  "doubleClick",
] as const;

/**
 * What a column's `CellEditBehavior.parseText` (or a column preset's `parse`)
 * returns: the value the text stands for, or `{ ok: false }` for text that is
 * not a value of the column, such as "abc" in a number column. A failure has
 * no value, so there is nothing to write.
 */
export type ParseResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false };

export type CellActivationGesture = "enter" | "space" | "click" | "doubleClick";

export type CellAvailability =
  | { readonly kind: "enabled" }
  | { readonly kind: "disabled"; readonly reason?: string };

export type CellActivationState = {
  readonly label: string;
  readonly availability: CellAvailability;
};

export type CellActivationDescription =
  | string
  | ((ctx: CellActivationContext) => CellActivationState);

export type CellActivationTrigger =
  | {
      readonly kind: "keyboard";
      readonly gesture: "enter" | "space";
    }
  | {
      readonly kind: "pointer";
      readonly gesture: "click" | "doubleClick";
    };

export type CellActivationColumnContext = {
  readonly id: ColId;
  readonly name: string;
  readonly meta?: unknown;
};

export type CellActionApi = {
  /** Expansion of a row's detail levels (see `LevelSchema.childLevels`). */
  readonly detailsExpansion: {
    canToggle: (target: { path: GridPath; row: LevelRow }) => boolean;
    isExpanded: (target: { path: GridPath; rowId: RowId }) => boolean;
    toggle: (target: { path: GridPath; rowId: RowId }) => void;
  };
  /**
   * Expansion of same-level tree rows (see `LevelSchema.tree`). A row can
   * toggle only in a tree level and only while it has children.
   */
  readonly treeExpansion: {
    canToggle: (target: { path: GridPath; row: LevelRow }) => boolean;
    isExpanded: (target: { path: GridPath; rowId: RowId }) => boolean;
    toggle: (target: { path: GridPath; rowId: RowId }) => void;
  };
};

export type CellActivationContext = {
  readonly trigger: CellActivationTrigger;
  readonly value: unknown;
  readonly row: LevelRow;
  readonly column: CellActivationColumnContext;
  readonly path: GridPath;
  readonly coord: Coord;
  readonly actions: CellActionApi;
};

export type CellActivation = {
  readonly startsOn: readonly CellActivationGesture[];
  readonly describe: CellActivationDescription;
  readonly run: (ctx: CellActivationContext) => void | Promise<void>;
};

export type CellRenderActivation = {
  readonly label: string;
  readonly availability: CellAvailability;
  readonly run: () => void;
};

export type GridCopyColumn<TRow = LevelRow> = {
  readonly header: string;
  readonly valueAt: (row: TRow, rowIndex: number) => unknown;
};

/**
 * What one selected column gives a copy. A copy without a header line takes
 * `valueAt`, one field per column, so the cells paste back cell for cell. A
 * copy with a header line takes `columns`, the column's data columns, which
 * default to `valueAt` under the header `column.id`.
 */
export type GridColumnCopy<TRow = LevelRow> = {
  readonly valueAt: (row: TRow, rowIndex: number) => unknown;
  readonly columns?: readonly GridCopyColumn<TRow>[];
};

/** Where a column's cells place their content across the cell's width. */
export type ColumnAlign = "left" | "right" | "center";

export type ColumnSortKey = {
  readonly field: ColId;
  readonly compare: (a: unknown, b: unknown) => number;
};

/**
 * How rows group by a column.
 */
export type ColumnGroupBehavior = {
  /**
   * Maps a cell value to its group key. Rows whose keys are equal
   * (SameValueZero) share a group; `null`, `undefined` and `""` all mean the
   * blank group. Default: the value itself. A key must be a string, number,
   * boolean or bigint, such as a day for a timestamp; any other key throws.
   */
  readonly key?: (value: unknown) => unknown;
  /**
   * The order of two keys that are not blank, for ordering a column's groups.
   * Default: the column's `compare` when the column has no `key` (keys are
   * then values); otherwise groups keep the order their first rows came in.
   */
  readonly compare?: (a: unknown, b: unknown) => number;
  /**
   * The group row's label for a key that is not blank. The blank group reads
   * "(Blank)". Default: the key as copy writes a cell value
   * (`cellToCsvString`).
   */
  readonly label?: (key: unknown) => string;
};

/**
 * A group aggregate: `"sum"` and `"avg"` of the finite numbers among the
 * values, `"min"` and `"max"` by the column's `compare` (a grouping source
 * rejects them on a column without one), `"count"` of the values that are
 * not blank, or a function of the group's values in display order. Values
 * are those of the group's data rows; blank values are left out of every
 * built-in aggregate.
 */
export type ColumnAggregate =
  | "sum"
  | "avg"
  | "min"
  | "max"
  | "count"
  | ((values: readonly unknown[]) => unknown);

/** How a grouped level shows its group rows (see `LevelSchema.grouping`). */
export type LevelGroupingConfig = {
  /**
   * Whether group rows start expanded, including groups that appear later.
   * Default: true.
   */
  readonly defaultExpanded?: boolean;
};

export type RowHeaderColumn<ColumnName extends string = ColId> =
  | { readonly column: ColumnName }
  | "empty-selectable-cell"
  | "none";

export function editStartsOn(
  column: { readonly edit?: { readonly startsOn: readonly CellEditGesture[] } },
  gesture: CellEditGesture,
): boolean {
  return column.edit?.startsOn.includes(gesture) ?? false;
}

/**
 * The cell action of `column` on `row`'s cell: the column's `activation`,
 * except on rows whose capabilities disable `cellActions`, which run none.
 */
export function cellActivationOf(
  row: LevelRow,
  column: { readonly activation?: CellActivation },
): CellActivation | undefined {
  return capabilitiesFor(row.kind).cellActions
    ? column.activation
    : undefined;
}

export function activationStartsOn(
  activation: CellActivation | undefined,
  gesture: CellActivationGesture,
): boolean {
  return activation?.startsOn.includes(gesture) ?? false;
}

export function describeCellActivation(
  activation: CellActivation,
  context: CellActivationContext,
): CellActivationState {
  if (typeof activation.describe === "string") {
    return {
      label: activation.describe,
      availability: { kind: "enabled" },
    };
  }
  return activation.describe(context);
}

/**
 * Same-level parent/child rows: the rows of one level form a tree through a
 * parent-key field, and render as one list under one header.
 *
 * Example: accounts whose `parent_id` column holds the row key of their
 * parent account. The grid derives depth, visibility, and expansion from the
 * flat rows a source delivers; the source keeps its sort and filter duties.
 * The column wrapped with `withTreeColumn` draws the indentation and the
 * expand control.
 */
export type LevelTreeConfig = {
  /**
   * Field in `TreeNode.columns` holding the parent's row key. `null`,
   * `undefined`, and `""` mark a top-level row. The value is compared with
   * row keys as `String(value)`.
   */
  readonly parentKeyField: string;
  /**
   * The value `addChild` writes into a new child's `parentKeyField`, read
   * from the parent row. Supply it when the field holds a typed key, such as
   * a number for an integer id, so a draft child stores the same value as
   * the rows the source delivers. `String` of the value must equal the
   * parent's row key. Default: the parent's row key.
   */
  readonly parentKeyValue?: (parent: TreeNode) => unknown;
};

/**
 * Whether a level's rows start expanded: `LevelSchema.defaultExpanded`,
 * else `true` for a tree level and `false` for any other level.
 */
export function levelDefaultExpanded(schema: {
  readonly defaultExpanded?: boolean;
  readonly tree?: LevelTreeConfig;
}): boolean {
  return schema.defaultExpanded ?? schema.tree !== undefined;
}

/**
 * Whether a level's group rows start expanded:
 * `LevelSchema.grouping.defaultExpanded`, else `true`.
 */
export function groupsDefaultExpanded(schema: {
  readonly grouping?: LevelGroupingConfig;
}): boolean {
  return schema.grouping?.defaultExpanded ?? true;
}
