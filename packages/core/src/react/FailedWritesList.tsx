import type { CSSProperties } from "react";
import { LevelPath, RowId } from "../core/shared";
import { topics, type FailedWriteView, type RowValuesView } from "../selectors";
import { cn } from "./internal/class-names";
import { formatFailure, formatLevelLabel } from "./internal/labels";
import { useTopic, type ReactGridRuntime } from "./grid-runtime";
import type { ColumnSchema } from "./schema";
import styles from "./failed-writes-list.module.css";

export interface FailedWritesListProps {
  readonly runtime: ReactGridRuntime;
  readonly className?: string;
  readonly style?: CSSProperties;
}

/**
 * Lists the grid's saves that failed, each with its level, what was to be saved,
 * why it was not, and buttons to retry it and to cancel the edit. It draws nothing
 * while there is none.
 *
 * `NuagridRoot` does not draw it: a host mounts it where it wants it, inside the
 * grid's provider or not. A failed remove or new row has no button in the grid, and
 * a failed save whose row is collapsed or gone has no place in it, so a grid that
 * saves needs this list or the host's own, made from `topics.failedWrites`.
 */
export function FailedWritesList({ runtime, className, style }: FailedWritesListProps) {
  const failedWrites = useTopic(runtime, topics.failedWrites());
  if (failedWrites.length === 0) return null;
  return (
    <ul
      className={cn(styles.list, className)}
      style={style}
      aria-label="Changes that were not saved"
      data-grid-part="failed-writes"
    >
      {failedWrites.map((write) => (
        <FailedWriteItem key={write.writeId} runtime={runtime} write={write} />
      ))}
    </ul>
  );
}

function FailedWriteItem({ runtime, write }: { readonly runtime: ReactGridRuntime; readonly write: FailedWriteView }) {
  const { path, writeId, kind, failure } = write;
  const levelSchema = runtime.schema.levels[LevelPath.levelName(path)];
  const masterRowId = RowId.masterOf(path);
  return (
    <li data-grid-part="failed-write" data-write-kind={kind} data-write-status={failure.status}>
      <span data-grid-part="failed-write-level">
        {formatLevelLabel(levelSchema)}
        {masterRowId ? <MasterRowLabel runtime={runtime} masterRowId={masterRowId} /> : null}
      </span>
      <span>{formatWrite(write, levelSchema.columns)}</span>
      <span data-grid-part="failed-write-reason">
        {formatFailure(kind === "remove" ? "removed" : "saved", failure)}
      </span>
      <button type="button" onClick={() => runtime.retryWrite(path, writeId)}>
        Retry
      </button>
      <button type="button" onClick={() => runtime.cancelWrite(path, writeId)}>
        Cancel edit
      </button>
    </li>
  );
}

/** Which row a level is under, while the level above lists that row. */
function MasterRowLabel({ runtime, masterRowId }: { readonly runtime: ReactGridRuntime; readonly masterRowId: RowId }) {
  const values = useTopic(runtime, topics.rowValues(masterRowId));
  const { columns } = runtime.schema.levels[LevelPath.levelName(RowId.levelPath(masterRowId))];
  return values ? ` of ${formatRowLabel(columns, values)}` : null;
}

/** What was to be saved: `BEAN-GUJI · Qty: 6`, `New row · Item: Kettle · Qty: 2` or `Remove BEAN-GUJI`. */
function formatWrite({ kind, colId, value, rowValues }: FailedWriteView, columns: readonly ColumnSchema[]): string {
  switch (kind) {
    case "set": {
      const column = columns.find(({ id }) => id === colId);
      return `${formatRowLabel(columns, rowValues)} · ${column?.name ?? colId}: ${formatValue(value)}`;
    }
    case "insert": {
      const entered = columns.filter(({ id }) => rowValues[id] !== undefined);
      return ["New row", ...entered.map(({ id, name }) => `${name}: ${formatValue(rowValues[id])}`)].join(" · ");
    }
    case "remove":
      return `Remove ${formatRowLabel(columns, rowValues)}`;
  }
}

/** A row as its first column has it. */
function formatRowLabel([firstColumn]: readonly ColumnSchema[], values: RowValuesView): string {
  return formatValue(firstColumn && values[firstColumn.id]);
}

function formatValue(value: unknown): string {
  return value === null || value === undefined || value === "" ? "empty" : String(value);
}
