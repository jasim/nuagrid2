// Framework-agnostic schema, navigation, editing, activation and grouping
// vocabulary shared between the core modules and the React renderer.
// No React imports here.

import { capabilitiesFor } from "./capabilities";
import type { CellCoordinate, ColId } from "./identity";
import type { LevelPath } from "./level-path";
import type { RowId } from "./row-id";
import type { LevelRow } from "./level-row";

export type NavigationDirection =
  | "up"
  | "down"
  | "left"
  | "right"
  | "next"
  | "previous"
  | "rowStart"
  | "rowEnd"
  | "start"
  | "end"
  | "pageUp"
  | "pageDown";

/** Where the cursor goes once an edit is saved. Not by a page: the length of one is known only where a key is pressed. */
export type CommitTarget = Exclude<NavigationDirection, "pageUp" | "pageDown"> | "stay";

/** What can open a cell's editor. `"tab"`: Tab, pressed in the open editor of the cell before it, or Shift+Tab in that of the cell after. */
export type CellEditGesture = "enter" | "type" | "doubleClick" | "tab";
export type NonTypedCellEditGesture = Exclude<CellEditGesture, "type">;

export type CellEditorStart =
  | {
      readonly kind: "type";
      readonly typedSeed: string;
    }
  | {
      readonly kind: NonTypedCellEditGesture;
    };

export const DEFAULT_CELL_EDIT_GESTURES: readonly CellEditGesture[] = ["enter", "type", "doubleClick", "tab"] as const;

/**
 * What a column's `CellEditBehavior.parseText` (or a column preset's `parse`)
 * returns: the value the text stands for, or `{ ok: false }` for text that is
 * not a value of the column, such as "abc" in a number column. A failure has
 * no value, so there is nothing to write.
 */
export type ParseResult = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

export type CellActivationGesture = "enter" | "space" | "click" | "doubleClick";

export type CellAvailability =
  { readonly status: "enabled" } | { readonly status: "disabled"; readonly reason?: string };

export type CellActivationState = {
  readonly label: string;
  readonly availability: CellAvailability;
};

export type CellActivationDescription = string | ((context: CellActivationContext) => CellActivationState);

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

/** What a cell's activation can do to the grid: expand and collapse rows. */
export type CellActivationActions = {
  /** Expansion of a row's detail levels (see `LevelSchema.childLevels`). */
  readonly detailsExpansion: {
    canToggle: (target: { path: LevelPath; row: LevelRow }) => boolean;
    isExpanded: (target: { path: LevelPath; rowId: RowId }) => boolean;
    toggle: (target: { path: LevelPath; rowId: RowId }) => void;
  };
  /**
   * Expansion of the rows under a row in its own level (see `RowNode.depth`). A
   * row can toggle only while it has some.
   */
  readonly rowExpansion: {
    canToggle: (target: { path: LevelPath; row: LevelRow }) => boolean;
    isExpanded: (target: { path: LevelPath; rowId: RowId }) => boolean;
    toggle: (target: { path: LevelPath; rowId: RowId }) => void;
  };
};

export type CellActivationContext = {
  readonly trigger: CellActivationTrigger;
  readonly value: unknown;
  readonly row: LevelRow;
  readonly column: CellActivationColumnContext;
  readonly path: LevelPath;
  readonly coordinate: CellCoordinate;
  readonly actions: CellActivationActions;
};

export type CellActivation = {
  readonly startsOn: readonly CellActivationGesture[];
  readonly describe: CellActivationDescription;
  readonly run: (context: CellActivationContext) => void | Promise<void>;
};

export type CellRenderActivation = {
  readonly label: string;
  readonly availability: CellAvailability;
  readonly run: () => void;
};

export type ColumnCopyColumn<Row = LevelRow> = {
  readonly header: string;
  readonly getValue: (row: Row, rowIndex: number) => unknown;
};

/**
 * What one selected column gives a copy. A copy without a header line takes
 * `getValue`, one value per column, so the cells paste back cell for cell. A
 * copy with a header line takes `columns`, the column's data columns, which
 * default to `getValue` under the header `column.id`.
 */
export type ColumnCopy<Row = LevelRow> = {
  readonly getValue: (row: Row, rowIndex: number) => unknown;
  readonly columns?: readonly ColumnCopyColumn<Row>[];
};

/** Where a column's cells place their content across the cell's width. */
export type ColumnAlign = "left" | "right" | "center";

export type ColumnSortKey = {
  /** Field in `LevelRow.values` to order by. It need not be a column. */
  readonly field: string;
  readonly compare: (a: unknown, b: unknown) => number;
};

/** How rows group by a column (`layOutByGroups`). */
export type ColumnGroupBehavior = {
  /**
   * Maps a cell value to its group key. Rows whose keys are equal
   * (SameValueZero) share a group; `null`, `undefined` and `""` all mean the
   * blank group. Default: the value itself. A key must be a string, number,
   * boolean or bigint, such as a day for a timestamp; any other key throws.
   */
  readonly getKey?: (value: unknown) => unknown;
  /**
   * The order of two keys that are not blank, for ordering a column's groups.
   * Default: the column's `compare` when the column has no `getKey` (keys are
   * then values); otherwise groups keep the order their first rows came in.
   */
  readonly compare?: (a: unknown, b: unknown) => number;
  /**
   * The heading's label for a key that is not blank. The blank group reads
   * "(Blank)". Default: the key as text.
   */
  readonly formatLabel?: (key: unknown) => string;
};

/**
 * A group aggregate: `"sum"` and `"average"` of the finite numbers among the
 * values, `"min"` and `"max"` by the column's `compare`, without which they
 * throw, `"count"` of the values that are not blank, or a function of the
 * group's values in the order the rows came in. Values are those of the
 * group's rows; blank values are left out of every built-in aggregate, and one
 * that is left with none, but for `"count"`, is null.
 */
export type ColumnAggregate = "sum" | "average" | "min" | "max" | "count" | ((values: readonly unknown[]) => unknown);

/** A literal is in kebab-case, as a `RowKind` is, because it is written to the DOM: `data-row-header-kind`. */
export type RowHeaderColumn<ColumnId extends string = ColId> =
  { readonly colId: ColumnId } | "empty-selectable-cell" | "none";

export function canEditStartOn(
  column: { readonly edit?: { readonly startsOn: readonly CellEditGesture[] } },
  gesture: CellEditGesture,
): boolean {
  return column.edit?.startsOn.includes(gesture) ?? false;
}

/**
 * The activation of `column` on `row`'s cell: the column's `activation`,
 * except on rows whose capabilities turn off `canActivateCells`, which have none.
 */
export function cellActivationOf(
  row: LevelRow,
  column: { readonly activation?: CellActivation },
): CellActivation | undefined {
  return capabilitiesFor(row.kind).canActivateCells ? column.activation : undefined;
}

export function canActivationStartOn(activation: CellActivation | undefined, gesture: CellActivationGesture): boolean {
  return activation?.startsOn.includes(gesture) ?? false;
}

export function describeCellActivation(
  activation: CellActivation,
  context: CellActivationContext,
): CellActivationState {
  if (typeof activation.describe === "string") {
    return {
      label: activation.describe,
      availability: { status: "enabled" },
    };
  }
  return activation.describe(context);
}
