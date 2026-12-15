import { memo, useLayoutEffect, useMemo, type CSSProperties } from "react";
import {
  childPath,
  pathKey,
  pathLevelName,
  rootPath,
  rowIdKey,
  rowKey,
  type GridPath,
  type LevelRow,
  type RowId,
  type TreeNode,
} from "../core/shared";
import type { DefaultExpanded } from "../core/transition";
import { templateColumns } from "../column-preset/width";
import presetStyles from "../column-preset/column-preset.module.css";
import { topics, type LevelId, type RuntimeGridView, type Topic } from "../selectors";
import type { ColumnSchema, GridSchema, LevelSchema } from "./schema";
import gridStyles from "./grid.module.css";
import { cn } from "./internal/class-names";
import { createGridRuntime, GridRuntimeProvider, useGridRuntime, useGridRuntimeEffect, useTopic } from "./grid-runtime";
import { GridLevelContext } from "./cells/ExpandableCellFrame";

export interface GridProps {
  /** Fixed for the life of a grid: pass the same object on every render. Another one starts a new grid. */
  readonly schema: GridSchema;
  readonly data: readonly TreeNode[];
  /** Which rows start expanded. Read when the grid starts. */
  readonly defaultExpanded?: DefaultExpanded;
  readonly className?: string;
  readonly style?: CSSProperties;
}

function formatLevelLabel(levelName: string): string {
  return levelName.length === 0 ? "" : levelName[0].toUpperCase() + levelName.slice(1);
}

// The shell adds "faulted" to the `life` the core reports.
const GRID_TOPIC: Topic<RuntimeGridView> = topics.grid();

/**
 * A grid over rows the host holds, for a host that needs nothing else from it.
 * It owns its runtime. A host that also runs commands or reads views makes the
 * runtime with `useGridRuntimeEffect` and draws it with `GridRoot`.
 */
export function Grid({ schema, data, defaultExpanded, className, style }: GridProps) {
  const runtime = useGridRuntimeEffect(() => createGridRuntime({ schema, data, defaultExpanded }), [schema]);

  // The runtime starts with the data of its first render; this sends what came after.
  useLayoutEffect(() => {
    // A faulted runtime refuses every command, and GridRoot already says so.
    if (!runtime || runtime.read(GRID_TOPIC).life === "faulted") return;
    runtime.dispatch({ do: "setData", structure: schema, data });
  }, [runtime, schema, data]);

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
 */
export function GridRoot({ className, style }: GridRootProps) {
  const runtime = useGridRuntime();
  const { life, rootLevel } = useTopic(runtime, GRID_TOPIC);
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

function GridLevel({ levelId, path, depth, className, style }: GridLevelProps & GridRootProps) {
  const runtime = useGridRuntime();
  const sequence = useTopic(runtime, topics.sequence(levelId));
  const level: LevelSchema | undefined = runtime.schema.levels[pathLevelName(path)];
  const levelContext = useMemo(() => level && { id: levelId, schema: level }, [levelId, level]);
  if (!level || !levelContext) return null;

  // A saved draft changes its row id and keeps its render key, so its element
  // stays. An id's render key never changes, so this read needs no subscription.
  const renderKeyOf = (rowId: RowId) => runtime.getSnapshot(topics.row(levelId, rowId))?.renderKey ?? rowId;
  const rows = sequence?.rows ?? [];
  const cols = templateColumns(level.columns);
  const gridStyle = {
    "--nua-grid-template-columns": cols,
    ...style,
  } as CSSProperties;

  return (
    <div
      role="grid"
      className={cn(gridStyles.root, presetStyles.presetGrid, className)}
      style={gridStyle}
      data-testid={depth === 0 ? "grid" : undefined}
      data-grid-path={pathKey(path)}
      data-grid-level={level.name}
      data-grid-depth={String(depth)}
      data-row-header-kind={level.rowHeaderColumn ?? "none"}
    >
      <div role="rowgroup" data-grid-part="header">
        {depth > 0 ? (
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
        <GridLevelContext.Provider value={levelContext}>
          {rows.map(({ id }) => (
            <GridRow
              key={rowIdKey(renderKeyOf(id))}
              level={level}
              levelId={levelId}
              path={path}
              depth={depth}
              rowId={id}
            />
          ))}
        </GridLevelContext.Provider>
      </div>
    </div>
  );
}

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

      {/* `details` lists the row's child levels in the order the schema declares them. */}
      {view.details.map((childLevelId, index) => (
        <DetailLevel
          key={childLevelId}
          levelId={childLevelId}
          path={childPath(path, rowKey(rowId), level.childLevels[index])}
          depth={depth + 1}
        />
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

/**
 * A child level under an expanded row; a level without rows draws nothing,
 * header included. Memoized so a change to the row above does not re-render it.
 */
const DetailLevel = memo(function DetailLevel({ levelId, path, depth }: GridLevelProps) {
  const sequence = useTopic(useGridRuntime(), topics.sequence(levelId));
  if (!sequence || sequence.rows.length === 0) return null;
  return (
    <div data-grid-part="child-level">
      <GridLevel levelId={levelId} path={path} depth={depth} />
    </div>
  );
});
