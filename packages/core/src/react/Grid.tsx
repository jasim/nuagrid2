import { memo, useCallback, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type PointerEvent } from "react";
import {
  createLevelRow,
  hasLoaded,
  isFetching,
  LevelPath,
  RowId,
  type LevelRow,
} from "../core/shared";
import type { DataSource } from "../core/data-source";
import { ListedRows } from "../core/listed-rows";
import { templateColumns } from "../column-preset/width";
import presetStyles from "../column-preset/column-preset.module.css";
import { topics, type LevelView } from "../selectors";
import { createGridRuntime } from "../shell";
import type { ColumnSchema, GridSchema, LevelSchema } from "./schema";
import gridStyles from "./grid.module.css";
import { cn } from "./internal/class-names";
import { pressTargetOf } from "./internal/dom-targets";
import {
  createCursorFocus,
  CursorFocusContext,
  DomRequests,
  recordFocusArrived,
  recordFocusLeft,
  useCursorFocus,
} from "./dom-requests";
import {
  GridRuntimeProvider,
  useGridRuntime,
  useOwnedGridRuntime,
  useTopic,
  type ReactGridRuntime,
} from "./grid-runtime";

export interface GridProps {
  /**
   * Fixed for the life of a grid. A grid keeps the schema it was mounted with
   * and ignores a later one; to start another grid, give `<Grid>` a new `key`.
   */
  readonly schema: GridSchema;
  /**
   * Where the rows are: `createInMemoryDataSource(rows)` for rows the host holds, or
   * the host's own data source. Fixed for the life of a grid, like `schema`; rows
   * that change later come through the data source and not through a prop.
   *
   * A fetch that fails, or brings rows the grid cannot show, such as two rows
   * of a level with one `rowKey`, is reported with `reportError`. The level
   * says so above the rows it had, and offers to fetch them again.
   */
  readonly dataSource: DataSource;
  /**
   * Whether rows show their detail levels until someone toggles them,
   * including rows that arrive later. Read once, when the grid is mounted.
   * Default: false.
   */
  readonly detailsExpandedByDefault?: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
}

function formatLevelLabel(levelName: string): string {
  return levelName.length === 0 ? "" : levelName[0].toUpperCase() + levelName.slice(1);
}

/**
 * A grid over a data source, for a host that needs nothing else from it. It
 * owns its runtime. A host that also runs commands or reads views makes the
 * runtime with `useOwnedGridRuntime` and draws it with `GridRoot`.
 */
export function Grid({ schema, dataSource, detailsExpandedByDefault, className, style }: GridProps) {
  const runtime = useOwnedGridRuntime(() => createGridRuntime({ schema, dataSource, detailsExpandedByDefault }));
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
  const [cursorFocus] = useState(createCursorFocus);
  const { life } = useTopic(runtime, topics.grid());
  if (life === "disposed") return null;
  if (life === "faulted") {
    return (
      <div role="alert" data-grid-part="fault" className={className} style={style}>
        This grid stopped because of an error.
      </div>
    );
  }
  return (
    <CursorFocusContext.Provider value={cursorFocus}>
      <GridLevel
        path={LevelPath.root(runtime.schema.rootLevel)}
        depth={0}
        className={className}
        style={style}
      />
    </CursorFocusContext.Provider>
  );
}

type GridLevelProps = {
  readonly path: LevelPath;
  readonly depth: number;
};

/**
 * One level: the root, or a level under an expanded row, which draws nothing,
 * header included, once it has loaded and has neither rows nor an error.
 * Memoized so a change to the row above does not re-render it.
 *
 * The root's box is the grid's outermost box, and holds the grid's one pointer
 * handler, its one keyboard handler and its one focusin/focusout pair; no
 * level under it, row or cell has one. It also carries out the grid's DOM
 * requests (`DomRequests`).
 */
const GridLevel = memo(function GridLevel({ path, depth, className, style }: GridLevelProps & GridRootProps) {
  const runtime = useGridRuntime();
  const view = useTopic(runtime, topics.level(path));
  const cursorFocus = useCursorFocus();
  const box = useRef<HTMLDivElement>(null);
  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => routePointerDown(runtime, event), [runtime]);
  const onFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => recordFocusArrived(runtime, cursorFocus, event.target),
    [runtime, cursorFocus],
  );
  const onBlur = useCallback((event: FocusEvent<HTMLDivElement>) => recordFocusLeft(cursorFocus, event.target), [cursorFocus]);
  const levelSchema: LevelSchema | undefined = runtime.schema.levels[LevelPath.levelName(path)];
  const isRoot = depth === 0;
  // A level that has ended has no view, and is about to be unmounted.
  if (!levelSchema || !view) return null;
  if (!isRoot && hasLoaded(view) && !view.error && view.rowCount === 0) return null;

  const gridStyle = {
    "--nua-grid-template-columns": templateColumns(levelSchema.columns),
    ...style,
  } as CSSProperties;

  const grid = (
    <div
      role="grid"
      className={cn(gridStyles.root, presetStyles.presetGrid, className)}
      style={gridStyle}
      data-testid={isRoot ? "grid" : undefined}
      data-grid-path={LevelPath.serialize(path)}
      data-grid-level={levelSchema.name}
      data-grid-depth={String(depth)}
      data-row-header-kind={levelSchema.rowHeaderColumn ?? "none"}
      aria-busy={isFetching(view) ? true : undefined}
      ref={isRoot ? box : undefined}
      onPointerDown={isRoot ? onPointerDown : undefined}
      onKeyDown={isRoot ? routeKeyDown : undefined}
      onFocus={isRoot ? onFocus : undefined}
      onBlur={isRoot ? onBlur : undefined}
    >
      <div role="rowgroup" data-grid-part="header">
        {!isRoot ? (
          <div data-grid-part="level-label-row">
            <div data-grid-part="level-label-cell">{formatLevelLabel(levelSchema.name)}</div>
          </div>
        ) : null}
        <div role="row" data-grid-part="header-row">
          {levelSchema.columns.map((column) => (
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
        <LevelStatusBand levelName={levelSchema.name} view={view} />
        <GridLevelRows levelSchema={levelSchema} path={path} depth={depth} />
      </div>
      {isRoot ? <DomRequests box={box} /> : null}
    </div>
  );
  return isRoot ? grid : <div data-grid-part="child-level">{grid}</div>;
});

/**
 * The grid's one pointer handler. The primary button going down on a cell
 * sends `press`; on a row's chevron it expands or collapses the row instead,
 * and on a level's Retry button it fetches the level again. Neither moves the
 * cursor, and the chevron does not take focus from the cursor's cell.
 */
function routePointerDown(runtime: ReactGridRuntime, event: PointerEvent<HTMLDivElement>): void {
  if (event.button !== 0) return;
  const pressed = pressTargetOf(event.target, event.currentTarget);
  switch (pressed.kind) {
    case "expandChevron": {
      const isExpanded = runtime.read(topics.row(pressed.rowId))?.isDetailsExpanded ?? false;
      event.preventDefault();
      runtime.dispatch({ do: "setDetailsExpanded", rowId: pressed.rowId, expanded: !isExpanded });
      return;
    }
    case "levelStatusRetry":
      runtime.dispatch({ do: "refetch", path: pressed.path });
      return;
    case "cell":
      runtime.dispatch({ do: "press", ...pressed.coord });
      return;
    case "none":
      return;
  }
}

/** The grid's one keyboard handler. It takes no key yet: the keys that move the cursor come in a later stage. */
function routeKeyDown(): void {}

/**
 * Says that a level is loading its first rows, or that its last fetch failed.
 * A refresh shows as `aria-busy` alone. The grid's pointer handler finds the
 * level of the Retry button from the level's box.
 */
function LevelStatusBand({ levelName, view }: { readonly levelName: string; readonly view: LevelView }) {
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
        {hasLoaded(view) ? `Couldn't refresh ${levelName}` : `Failed to load ${levelName}`}:{" "}
        {view.error.message}
      </span>
      <button type="button" data-grid-part="level-status-retry">
        Retry
      </button>
    </div>
  );
}

/** The rows of a level, in order. Apart from `GridLevel` so that they are not gone through when only its status changes. */
const GridLevelRows = memo(function GridLevelRows({
  levelSchema,
  path,
  depth,
}: GridLevelProps & { readonly levelSchema: LevelSchema }) {
  const sequence = useTopic(useGridRuntime(), topics.rowSequence(path));
  // Every row, until the grid draws only those in view. Only the two positions change then.
  const refs = sequence ? ListedRows.refsBetween(sequence, 0, ListedRows.count(sequence)) : [];
  return refs.map(({ id, renderKey }) => (
    <GridRow key={RowId.serialize(renderKey)} levelSchema={levelSchema} path={path} depth={depth} rowId={id} />
  ));
});

/** A row and, while it is expanded, its detail levels. Memoized: it re-renders when its own view changes. */
const GridRow = memo(function GridRow({
  levelSchema,
  path,
  depth,
  rowId,
}: GridLevelProps & { readonly levelSchema: LevelSchema; readonly rowId: RowId }) {
  const runtime = useGridRuntime();
  const cursorFocus = useCursorFocus();
  const view = useTopic(runtime, topics.row(rowId));
  // Made again only for a new node, so a host's renderer that memoizes on the row keeps it while the row is expanded or collapsed.
  const node = view?.node;
  const row = useMemo(() => node && createLevelRow(rowId, node), [rowId, node]);
  // The row left the data; its level is about to stop drawing it.
  if (!view || !row) return null;

  return (
    <>
      <div
        role="row"
        data-grid-part="row"
        data-row-id={RowId.serialize(rowId)}
        data-row-key={RowId.rowKey(rowId)}
        data-row-kind={row.kind}
        data-row-variant={row.variant}
        data-expanded={view.isDetailsExpanded ? "true" : undefined}
        data-cursor={view.isCursor ? "true" : undefined}
        tabIndex={view.isCursor ? 0 : undefined}
        ref={view.isCursor ? cursorFocus.setCursorElement : undefined}
      >
        {levelSchema.columns.map((column) => (
          <GridCell key={column.id} path={path} row={row} column={column} />
        ))}
      </div>

      {view.details.map((detail) => (
        <GridLevel key={LevelPath.serialize(detail)} path={detail} depth={depth + 1} />
      ))}
    </>
  );
});

/**
 * A cell. It takes its value from its own topic, and also renders with its row:
 * a column's renderer is given the whole row and may show any of its values.
 * The cursor's cell is the grid's one tab stop, or with no cursor the cell
 * `CellView.isTabStop` says.
 */
function GridCell({
  path,
  row,
  column,
}: {
  readonly path: LevelPath;
  readonly row: LevelRow;
  readonly column: ColumnSchema;
}) {
  const runtime = useGridRuntime();
  const cursorFocus = useCursorFocus();
  const view = useTopic(runtime, topics.cell(row.id, column.id));
  if (!view) return null;

  return (
    <div
      role="gridcell"
      data-grid-part="cell"
      data-col-id={column.id}
      data-align={column.align ?? "left"}
      data-cell-status="none"
      data-cursor={view.isCursor ? "true" : undefined}
      tabIndex={view.isTabStop ? 0 : undefined}
      ref={view.isCursor ? cursorFocus.setCursorElement : undefined}
    >
      <div data-grid-part="cell-content">
        {column.renderCell({ value: view.value, row, column, path, activation: null })}
      </div>
    </div>
  );
}
