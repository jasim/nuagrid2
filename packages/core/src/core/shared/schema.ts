// Framework-agnostic schema, navigation, editing, activation and grouping
// vocabulary shared between the core modules and the React renderer.
// No React imports here.

import { capabilitiesFor } from "./capabilities";
import type { ColId } from "./identity";
import type { LevelPath } from "./level-path";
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

/** What Enter and Space do on a column's cell when the user is not editing it, such as opening the customer it names. */
export type CellActivation = {
  /** Whether the cell of `row` has the action. It may read the row and nothing else. Where it says no, the key goes on to the next thing it can mean. The blank row, which has no values yet, is asked about too. Omitted: on every record and new row. A computed record, a heading and a total never have it. */
  readonly canActivate?: (row: LevelRow) => boolean;
  /** Does it. The grid calls it while the key is being handled, so it may open a browser tab. What it throws or rejects with goes to the `error` listeners. */
  readonly run: (context: CellActivationContext) => void | Promise<void>;
};

/** The cell whose action runs. `value` is what it shows, also while that is not saved. */
export type CellActivationContext = {
  readonly value: unknown;
  readonly row: LevelRow;
  readonly path: LevelPath;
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

/** Returns the action that the cell of `row` in `column` has: `column.activation`, when the kind of the row allows one (`canActivateCells`) and `canActivate` does not say no. */
export function cellActivationOf(
  row: LevelRow,
  column: { readonly activation?: CellActivation },
): CellActivation | undefined {
  const { activation } = column;
  if (!activation || !capabilitiesFor(row.kind).canActivateCells) return undefined;
  return (activation.canActivate?.(row) ?? true) ? activation : undefined;
}
