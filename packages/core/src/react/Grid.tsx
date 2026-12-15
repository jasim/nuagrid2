import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  pathKey,
  pathLevelName,
  rootPath,
  rowIdKey,
  rowKey,
  type DefaultExpanded,
  type GridPath,
  type LevelRow,
  type RowId,
  type TreeNode,
} from "../core/shared";
import { templateColumns } from "../column-preset/width";
import presetStyles from "../column-preset/column-preset.module.css";
import { topics, type LevelId } from "../selectors";
import { createGridRuntime, reportToHost } from "../shell";
import type { ColumnSchema, GridSchema, LevelSchema } from "./schema";
import gridStyles from "./grid.module.css";
import { cn } from "./internal/class-names";
import {
  GridLevelContext,
  GridRuntimeProvider,
  reportBadData,
  useGridRuntime,
  useGridRuntimeEffect,
  useTopic,
  type GridRuntime,
} from "./grid-runtime";

// The host's bundler replaces `process.env.NODE_ENV`, as it does for React.
declare const process: { readonly env: { readonly NODE_ENV?: string } };

export interface GridProps {
  /**
   * Fixed for the life of a grid. A grid keeps the schema it was mounted with
   * and ignores a later one; to start another grid, give `<Grid>` a new `key`.
   */
  readonly schema: GridSchema;
  /**
   * The rows. They are immutable: pass a new `TreeNode` for a row that changed,
   * and keep the objects of the others, which are then not drawn again.
   *
   * Data the grid cannot show, such as two rows of a level with one
   * `rowKey`, is reported with `reportError` and the last good rows stay. The
   * rows under a collapsed row are read when it is expanded; if the grid cannot
   * show those, that is reported then and the row stays collapsed.
   */
  readonly data: readonly TreeNode[];
  /**
   * Which rows are expanded until someone toggles them, including rows that
   * arrive later. Read once, when the grid is mounted. Default: all.
   */
  readonly defaultExpanded?: DefaultExpanded;
  readonly className?: string;
  readonly style?: CSSProperties;
}

function formatLevelLabel(levelName: string): string {
  return levelName.length === 0 ? "" : levelName[0].toUpperCase() + levelName.slice(1);
}

/**
 * A grid over rows the host holds, for a host that needs nothing else from it.
 * It owns its runtime. A host that also runs commands or reads views makes the
 * runtime with `useGridRuntimeEffect` and draws it with `GridRoot`.
 */
export function Grid({ schema, data, defaultExpanded, className, style }: GridProps) {
  // What a grid is started with, kept from the first render: no later prop restarts it.
  const [start] = useState({ schema, defaultExpanded });
  const runtime = useGridRuntimeEffect(() => createGridRuntime(start));
  useSchemaChangeWarning(start.schema, schema);

  // Whether the runtime has ever had rows to draw, once it has been sent some.
  const [sent, setSent] = useState<{ readonly runtime: GridRuntime; readonly drawable: boolean } | null>(null);

  // A layout effect, so the rows are on the page before the browser paints.
  useLayoutEffect(() => {
    if (!runtime) return;
    const drawable = sendRows(runtime, data);
    setSent((before) =>
      before?.runtime === runtime && (before.drawable || !drawable) ? before : { runtime, drawable },
    );
  }, [runtime, data]);

  if (!runtime || sent?.runtime !== runtime) return null;
  if (!sent.drawable) {
    return (
      <GridAlert part="data-error" className={className} style={style}>
        This grid cannot show its data.
      </GridAlert>
    );
  }
  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridRoot className={className} style={style} />
    </GridRuntimeProvider>
  );
}

/** In development, tells a host once per grid that its new schema is ignored. */
function useSchemaChangeWarning(original: GridSchema, schema: GridSchema): void {
  const hasWarned = useRef(false);
  useEffect(() => {
    if (process.env.NODE_ENV === "production" || schema === original || hasWarned.current) return;
    hasWarned.current = true;
    console.warn(
      "<Grid> was given another `schema` after it was mounted. It keeps the one it started with. " +
        "Pass the same object on every render, or give <Grid> a new `key` to start another grid.",
    );
  }, [original, schema]);
}

/**
 * Gives the runtime the host's rows, and says whether there is now something
 * to draw. It never throws: it runs in an effect, where a throw would unmount
 * the host's app along with the grid.
 */
function sendRows(runtime: GridRuntime, data: readonly TreeNode[]): boolean {
  // A faulted runtime throws on every command, and GridRoot already says so.
  if (runtime.read(topics.grid()).life === "faulted") return true;
  try {
    return !reportBadData(runtime.dispatch({ do: "setData", data }));
  } catch (error) {
    // A bug in the grid. The runtime has faulted, which is what GridRoot will draw.
    reportToHost(error);
    return true;
  }
}

function GridAlert({
  part,
  className,
  style,
  children,
}: GridRootProps & { readonly part: "fault" | "data-error"; readonly children: ReactNode }) {
  return (
    <div role="alert" data-grid-part={part} className={className} style={style}>
      {children}
    </div>
  );
}

export interface GridRootProps {
  readonly className?: string;
  readonly style?: CSSProperties;
}

/**
 * Draws the provider's runtime, with divs and CSS Grid, from its root level
 * down. A runtime that has faulted takes no more commands, so an error
 * replaces the grid; the host starts a new one.
 */
export function GridRoot({ className, style }: GridRootProps) {
  const runtime = useGridRuntime();
  const { life, rootLevel } = useTopic(runtime, topics.grid());
  if (life === "disposed") return null;
  if (life === "faulted") {
    return (
      <GridAlert part="fault" className={className} style={style}>
        This grid stopped because of an error.
      </GridAlert>
    );
  }
  return (
    <GridLevel
      levelId={rootLevel}
      path={rootPath(runtime.schema.rootLevel)}
      depth={0}
      className={className}
      style={style}
    />
  );
}

type GridLevelProps = {
  readonly levelId: LevelId;
  readonly path: GridPath;
  readonly depth: number;
};

/**
 * One level: the root, or a level under an expanded row, which draws nothing,
 * header included, while it has no rows. Memoized so a change to the row above
 * does not re-render it.
 */
const GridLevel = memo(function GridLevel({ levelId, path, depth, className, style }: GridLevelProps & GridRootProps) {
  const runtime = useGridRuntime();
  const sequence = useTopic(runtime, topics.sequence(levelId));
  const level: LevelSchema | undefined = runtime.schema.levels[pathLevelName(path)];
  const isRoot = depth === 0;
  // A level that has ended has no sequence, and is about to be unmounted.
  if (!level || !sequence || (!isRoot && sequence.rows.length === 0)) return null;

  const cols = templateColumns(level.columns);
  const gridStyle = {
    "--nua-grid-template-columns": cols,
    ...style,
  } as CSSProperties;

  const grid = (
    <div
      role="grid"
      className={cn(gridStyles.root, presetStyles.presetGrid, className)}
      style={gridStyle}
      data-testid={isRoot ? "grid" : undefined}
      data-grid-path={pathKey(path)}
      data-grid-level={level.name}
      data-grid-depth={String(depth)}
      data-row-header-kind={level.rowHeaderColumn ?? "none"}
    >
      <div role="rowgroup" data-grid-part="header">
        {!isRoot ? (
          <div data-grid-part="level-label-row">
            <div data-grid-part="level-label-cell">{formatLevelLabel(level.name)}</div>
          </div>
        ) : null}
        <div role="row" data-grid-part="header-row">
          {level.columns.map((column) => (
            <div
              key={column.id}
              role="columnheader"
              data-grid-part="header-cell"
              data-col-id={column.id}
              data-align={column.align ?? "left"}
              data-sortable="false"
            >
              <span data-grid-part="cell-content">{column.name}</span>
            </div>
          ))}
        </div>
      </div>

      <div role="rowgroup" data-grid-part="body">
        <GridLevelContext.Provider value={levelId}>
          {sequence.rows.map(({ id, renderKey }) => (
            <GridRow key={rowIdKey(renderKey)} level={level} levelId={levelId} path={path} depth={depth} rowId={id} />
          ))}
        </GridLevelContext.Provider>
      </div>
    </div>
  );
  return isRoot ? grid : <div data-grid-part="child-level">{grid}</div>;
});

/** A row and, while it is expanded, its detail levels. Memoized: it re-renders when its own view changes. */
const GridRow = memo(function GridRow({
  level,
  levelId,
  path,
  depth,
  rowId,
}: GridLevelProps & { readonly level: LevelSchema; readonly rowId: RowId }) {
  const runtime = useGridRuntime();
  const view = useTopic(runtime, topics.row(levelId, rowId));
  // The row left the data; its level is about to stop drawing it.
  if (!view) return null;
  const { row } = view;

  return (
    <>
      <div
        role="row"
        data-grid-part="row"
        data-row-id={rowIdKey(rowId)}
        data-row-key={rowKey(rowId)}
        data-row-kind={row.kind}
        data-row-variant={row.variant}
        data-expanded={view.detailsExpanded ? "true" : undefined}
      >
        {level.columns.map((column) => (
          <GridCell key={column.id} levelId={levelId} path={path} row={row} column={column} />
        ))}
      </div>

      {view.details.map((detail) => (
        <GridLevel key={detail.id} levelId={detail.id} path={detail.path} depth={depth + 1} />
      ))}
    </>
  );
});

/**
 * A cell. It takes its value from its own topic, and also renders with its row:
 * a column's renderer is given the whole row and may show any of its values.
 */
function GridCell({
  levelId,
  path,
  row,
  column,
}: {
  readonly levelId: LevelId;
  readonly path: GridPath;
  readonly row: LevelRow;
  readonly column: ColumnSchema;
}) {
  const runtime = useGridRuntime();
  const view = useTopic(runtime, topics.cell(levelId, row.id, column.id));
  if (!view) return null;

  return (
    <div
      role="gridcell"
      data-grid-part="cell"
      data-col-id={column.id}
      data-align={column.align ?? "left"}
      data-cell-status="none"
    >
      <div data-grid-part="cell-content">
        {column.renderCell({ value: view.value, row, column, path, activation: null })}
      </div>
    </div>
  );
}
