import { useCallback, useMemo, useSyncExternalStore } from "react";
import { columnPresetOf, isNumericPreset, resolvedPresetOf } from "../column-preset/preset";
import presetStyles from "../column-preset/column-preset.module.css";
import type { CellRange } from "../core/cell-range";
import { ListedRows } from "../core/listed-rows";
import {
  canHighlightCellRange,
  depthOf,
  isNodeBackedLevelRow,
  summingOfCell,
  type ColId,
  type LevelPath,
  type LevelRow,
} from "../core/shared";
import { finiteNumericValue } from "../core/values";
import { topics } from "../selectors";
import { columnsOfRange } from "./clipboard";
import { cellTextAttributes } from "./cells/CellText";
import { useGridRuntime, useTopic, type ReactGridRuntime } from "./grid-runtime";
import { rowSelectorOf, type ColumnSchema, type GridSchema, type LevelSchema } from "./schema";

/**
 * The sums of the highlighted cells, each under its column: for the columns of kind
 * `number`, `currency` and `percentage`, in the column's own format. It is there while a
 * range of the level at `path` holds a number in one of these.
 */
export function RangeSum({
  path,
  levelSchema,
  frozenColId,
}: {
  readonly path: LevelPath;
  readonly levelSchema: LevelSchema;
  readonly frozenColId: ColId | undefined;
}) {
  const range = useRangeIn(useGridRuntime(), path);
  return range && <SumsOfRange range={range} levelSchema={levelSchema} frozenColId={frozenColId} />;
}

/** Whether the grid can have a range of cells, in some level with a column of numbers. */
export function canShowRangeSum(runtime: ReactGridRuntime): boolean {
  if (!canHighlightCellRange(runtime)) return false;
  return Object.values(runtime.schema.levels).some(({ columns }) => columns.some(isColumnOfNumbers));
}

function isColumnOfNumbers(column: ColumnSchema): boolean {
  const preset = columnPresetOf(column);
  return preset !== undefined && isNumericPreset(preset);
}

/** The range, when it is in the level at `path` and is more than one cell. Only then does a move of the cursor render the component again. */
function useRangeIn(runtime: ReactGridRuntime, path: LevelPath): CellRange | null {
  const subscribe = useCallback((listener: () => void) => runtime.subscribe(topics.cellRange(), listener), [runtime]);
  const getRange = () => {
    const range = runtime.getSnapshot(topics.cellRange());
    if (range?.path !== path) return null;
    const isOneCell = range.to - range.from === 1 && range.firstColId === range.lastColId;
    return isOneCell ? null : range;
  };
  return useSyncExternalStore(subscribe, getRange, getRange);
}

function SumsOfRange({
  range,
  levelSchema,
  frozenColId,
}: {
  readonly range: CellRange;
  readonly levelSchema: LevelSchema;
  readonly frozenColId: ColId | undefined;
}) {
  const runtime = useGridRuntime();
  const listedRows = useTopic(runtime, topics.listedRows(range.path));
  const sums = useMemo(() => {
    const rows = listedRows ? ListedRows.between(listedRows, range.from, range.to) : [];
    return new Map(columnsOfRange(runtime, range).map((column) => [column.id, sumTextOf(column, rows)]));
  }, [runtime, listedRows, range]);

  if (![...sums.values()].some((text) => text !== null)) return null;
  return (
    <div role="rowgroup" data-grid-part="range-sum" className={presetStyles.rangeSum}>
      <div role="row" className={presetStyles.rangeSumRow}>
        {rowSelectorOf(levelSchema) ? <div role="gridcell" data-frozen="true" /> : null}
        {levelSchema.columns.map(({ id }) => {
          const text = sums.get(id) ?? null;
          return (
            <div
              key={id}
              role="gridcell"
              data-grid-part="range-sum-cell"
              data-col-id={id}
              data-frozen={id === frozenColId ? "true" : undefined}
            >
              {text === null ? null : (
                <div className={presetStyles.rangeSumContent}>
                  <span className={presetStyles.rangeSumLabel}>Sum</span>
                  <span
                    className={presetStyles.rangeSumValue}
                    data-grid-part="range-sum-value"
                    {...cellTextAttributes({ font: "number", tone: "strong" })}
                  >
                    {text}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The sum of the numbers that `rows` have in `column`, as its cells write a number.
 * Null when it is not a column of numbers, or has none there. `rows` are in listed
 * order, so the rows under a row are the deeper ones that follow it.
 */
function sumTextOf(column: ColumnSchema, rows: readonly LevelRow[]): string | null {
  if (!isColumnOfNumbers(column)) return null;
  let sum: number | null = null;
  // Costs 30 stands over Travel 10 and Meals 20, and the 30 already includes them. So once
  // a total is counted, the deeper rows that follow it are passed over.
  let depthOfCountedTotal: number | null = null;
  for (const row of rows) {
    const depth = isNodeBackedLevelRow(row) ? depthOf(row.source) : 0;
    if (depthOfCountedTotal !== null && depth > depthOfCountedTotal) continue;
    depthOfCountedTotal = null;

    // A parent without a number includes nothing, so the rows under it still count.
    const value = finiteNumericValue(row.values[column.id]);
    const summing = summingOfCell(row.kind, column);
    if (value === null || summing === "none") continue;

    sum = (sum ?? 0) + value;
    if (summing === "total") depthOfCountedTotal = depth;
  }
  // Amounts that cancel out can leave a tiny negative number, such as -3e-17, which would be written as -0.00.
  return sum === null ? null : resolvedPresetOf(column)!.valueCodec.format(Number(sum.toFixed(10)) + 0);
}
