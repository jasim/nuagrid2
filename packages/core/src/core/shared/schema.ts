// Framework-agnostic schema, navigation, editing, activation and grouping
// vocabulary shared between the core modules and the React renderer.
// No React imports here.

import { capabilitiesFor } from "./capabilities";
import type { CellCoordinate, ColId } from "./identity";
import type { LevelPath } from "./level-path";
import type { RowId } from "./row-id";
import type { LevelRow } from "./level-row";

// ============================================================================
// Types
// ============================================================================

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

/** Cursor movement direction after `commitEdit` (excludes `pageUp`/`pageDown` because page size is only known on keyboard events). */
export type CommitTarget = Exclude<NavigationDirection, "pageUp" | "pageDown"> | "stay";

/** Gesture that can open a cell editor (`"tab"` means Tab/Shift+Tab moving from an open editor in an adjacent cell). */
export type CellEditGesture = "enter" | "type" | "doubleClick" | "tab";
export type NonTypedCellEditGesture = Exclude<CellEditGesture, "type">;

/** Gesture payload describing how a cell editor was opened (carries `typedSeed` for `"type"`). */
export type CellEditorStart =
  | {
      readonly kind: "type";
      readonly typedSeed: string;
    }
  | {
      readonly kind: NonTypedCellEditGesture;
    };

/**
 * Outcome returned by a column's `parseText` (or preset `parse`): `{ ok: true,
 * value }` when the text parses cleanly, or `{ ok: false }` when the text is
 * invalid for that column (for example `"abc"` in a numeric column).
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

/** Grid expansion actions exposed to `CellActivation.run` and `describe`. */
export type CellActivationActions = {
  /** Detail-level expansion (`LevelSchema.childLevels`) for a master row. */
  readonly detailsExpansion: {
    canToggle: (target: { path: LevelPath; row: LevelRow }) => boolean;
    isExpanded: (target: { path: LevelPath; rowId: RowId }) => boolean;
    toggle: (target: { path: LevelPath; rowId: RowId }) => void;
  };
  /** Outline child-row expansion (`RowNode.depth`) within a level (toggleable only when the row has deeper rows beneath it). */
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
 * Copy serialization for a column. Plain (headerless) copy reads `getValue`
 * (one value per column so cells paste back 1-to-1). Headered or CSV copy
 * reads `columns` when provided, falling back to `getValue` under `column.id`.
 */
export type ColumnCopy<Row = LevelRow> = {
  readonly getValue: (row: Row, rowIndex: number) => unknown;
  readonly columns?: readonly ColumnCopyColumn<Row>[];
};

/** Horizontal text alignment for cells in a column. */
export type ColumnAlign = "left" | "right" | "center";

/** Sort comparator targeting `field` inside `LevelRow.values` (which does not need to match a column ID). */
export type ColumnSortKey = {
  readonly field: string;
  readonly compare: (a: unknown, b: unknown) => number;
};

/** Grouping hooks read by `layOutByGroups` for a column. */
export type ColumnGroupBehavior = {
  /**
   * Extracts the group key from a cell value (defaults to the value itself).
   * Equal keys (SameValueZero) share a group, and `null`, `undefined`, and
   * `""` map to the blank group. Non-empty keys must be `string`, `number`,
   * `boolean`, or `bigint`, because any other type throws in `layOutByGroups`.
   */
  readonly getKey?: (value: unknown) => unknown;
  /**
   * Orders non-blank group keys. Defaults to the column's `compare` when
   * `getKey` is omitted, and otherwise groups stay in first-seen input order.
   */
  readonly compare?: (a: unknown, b: unknown) => number;
  /** Formats a non-blank group key as the header label (defaults to `String(key)`, while blank groups always display `"(Blank)"`). */
  readonly formatLabel?: (key: unknown) => string;
};

/**
 * How `layOutByGroups` totals a column in each heading, and `appendTotalRow` in
 * its total row:
 * - `"sum"` / `"average"`: over finite numeric values (`null` if none).
 * - `"min"` / `"max"`: using `column.compare` (`null` if none, and throws if
 *   `compare` is omitted).
 * - `"count"`: count of non-empty values.
 * - function: receives all raw values in row order, including empty values.
 */
export type ColumnAggregate = "sum" | "average" | "min" | "max" | "count" | ((values: readonly unknown[]) => unknown);

/** Selects which column acts as the semantic row header (uses kebab-case literals because renderers write them to `data-row-header-kind`). */
export type RowHeaderColumn<ColumnId extends string = ColId> =
  { readonly colId: ColumnId } | "empty-selectable-cell" | "none";

// ============================================================================
// Constructors
// ============================================================================

/** Default gestures that start cell editing when a column does not override `startsOn`. */
export const DEFAULT_CELL_EDIT_GESTURES: readonly CellEditGesture[] = ["enter", "type", "doubleClick", "tab"] as const;

// ============================================================================
// Reads
// ============================================================================

/** Returns whether the rows of a level, and its header, start with a checkbox. */
export function hasRowCheckboxes({ rowHeaderColumn }: { readonly rowHeaderColumn?: RowHeaderColumn }): boolean {
  return rowHeaderColumn === "empty-selectable-cell";
}

/** Returns `true` when `column.edit` is configured and its `startsOn` list includes `gesture`. */
export function canEditStartOn(
  column: { readonly edit?: { readonly startsOn: readonly CellEditGesture[] } },
  gesture: CellEditGesture,
): boolean {
  return column.edit?.startsOn.includes(gesture) ?? false;
}

/** Returns `column.activation` when `capabilitiesFor(row.kind).canActivateCells` is `true`, or `undefined` otherwise. */
export function cellActivationOf(
  row: LevelRow,
  column: { readonly activation?: CellActivation },
): CellActivation | undefined {
  return capabilitiesFor(row.kind).canActivateCells ? column.activation : undefined;
}

/** Returns `true` when `activation` is defined and its `startsOn` list includes `gesture`. */
export function canActivationStartOn(activation: CellActivation | undefined, gesture: CellActivationGesture): boolean {
  return activation?.startsOn.includes(gesture) ?? false;
}

/** Evaluates `activation.describe` into a `CellActivationState` (a string description produces an `"enabled"` state with that label). */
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
