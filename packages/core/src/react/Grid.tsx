import { memo, type CSSProperties } from "react";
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
} from "../core/shared";
import type { GridAdapter } from "../core/data-source";
import { templateColumns } from "../column-preset/width";
import presetStyles from "../column-preset/column-preset.module.css";
import { topics, type LevelId, type LevelView } from "../selectors";
import { createGridRuntime } from "../shell";
import type { ColumnSchema, GridSchema, LevelSchema } from "./schema";
import gridStyles from "./grid.module.css";
import { cn } from "./internal/class-names";
import {
  GridLevelContext,
  GridRuntimeProvider,
  useGridRuntime,
  useGridRuntimeEffect,
  useTopic,
} from "./grid-runtime";

export interface GridProps {
  /**
   * Fixed for the life of a grid. A grid keeps the schema it was mounted with
   * and ignores a later one; to start another grid, give `<Grid>` a new `key`.
   */
  readonly schema: GridSchema;
  /**
   * Where the rows are: `inMemoryDataSource(rows)` for rows the host holds, or
   * the host's own adapter. Fixed for the life of a grid, like `schema`; rows
   * that change later come through the data source and not through a prop.
   *
   * A fetch that fails, or brings rows the grid cannot show, such as two rows
   * of a level with one `rowKey`, is reported with `reportError`. The level
   * says so above the rows it had, and offers to fetch them again.
   */
  readonly dataSource: GridAdapter;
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
 * A grid over a data source, for a host that needs nothing else from it. It
 * owns its runtime. A host that also runs commands or reads views makes the
 * runtime with `useGridRuntimeEffect` and draws it with `GridRoot`.
 */
export function Grid({ schema, dataSource, defaultExpanded, className, style }: GridProps) {
  const runtime = useGridRuntimeEffect(() => createGridRuntime({ schema, dataSource, defaultExpanded }));
  if (!runtime) return null;
  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridRoot className={className} style={style} />
    </GridRuntimeProvider>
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
 *
 * A new cell value re-renders the cell's row, but not its level.
 */
export function GridRoot({ className, style }: GridRootProps) {
  const runtime = useGridRuntime();
  const { life, rootLevel } = useTopic(runtime, topics.grid());
  if (life === "disposed") return null;
  if (life === "faulted") {
    return (
      <div role="alert" data-grid-part="fault" className={className} style={style}>
        This grid stopped because of an error.
      </div>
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
 * header included, once it has loaded and has no rows. Memoized so a change to
 * the row above does not re-render it.
 */
const GridLevel = memo(function GridLevel({ levelId, path, depth, className, style }: GridLevelProps & GridRootProps) {
  const runtime = useGridRuntime();
  const view = useTopic(runtime, topics.level(levelId));
  const level: LevelSchema | undefined = runtime.schema.levels[pathLevelName(path)];
  const isRoot = depth === 0;
  // A level that has ended has no view, and is about to be unmounted.
  if (!level || !view) return null;
  const hasLoaded = view.status === "ready" || view.status === "refreshing";
  if (!isRoot && hasLoaded && view.rowCount === 0) return null;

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
      aria-busy={view.status === "initialLoading" || view.status === "refreshing" ? true : undefined}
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
        <LevelStatusBand levelId={levelId} levelName={level.name} view={view} />
        <LevelRows level={level} levelId={levelId} path={path} depth={depth} />
      </div>
    </div>
  );
  return isRoot ? grid : <div data-grid-part="child-level">{grid}</div>;
});

/** Says that a level is loading its first rows, or that its last fetch failed. A refresh shows as `aria-busy` alone. */
function LevelStatusBand({
  levelId,
  levelName,
  view,
}: {
  readonly levelId: LevelId;
  readonly levelName: string;
  readonly view: LevelView;
}) {
  const runtime = useGridRuntime();
  if (view.status === "initialLoading") {
    return (
      <div role="status" data-grid-part="level-status" data-grid-status="loading">
        Loading {levelName}…
      </div>
    );
  }
  if (!view.error) return null;
  return (
    <div role="alert" data-grid-part="level-status" data-grid-status="error">
      <span>
        {view.status === "initialError" ? `Failed to load ${levelName}` : `Couldn't refresh ${levelName}`}:{" "}
        {view.error.message}
      </span>
      <button
        type="button"
        data-grid-part="level-status-retry"
        onClick={() => runtime.dispatch({ do: "refetch", level: levelId })}
      >
        Retry
      </button>
    </div>
  );
}

/** The rows of a level, in order. Apart from `GridLevel` so that they are not gone through when only its status changes. */
const LevelRows = memo(function LevelRows({
  level,
  levelId,
  path,
  depth,
}: GridLevelProps & { readonly level: LevelSchema }) {
  const sequence = useTopic(useGridRuntime(), topics.sequence(levelId));
  return (
    <GridLevelContext.Provider value={levelId}>
      {sequence?.rows.map(({ id, renderKey }) => (
        <GridRow key={rowIdKey(renderKey)} level={level} levelId={levelId} path={path} depth={depth} rowId={id} />
      ))}
    </GridLevelContext.Provider>
  );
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
