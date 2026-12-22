import { memo, useCallback, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type PointerEvent } from "react";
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
import { keyTargetOf, pressTargetOf } from "./internal/dom-targets";
import { rowsPerPageAt } from "./internal/rows-per-page";
import {
  createCursorFocus,
  CursorFocusContext,
  DomRequests,
  recordFocusArrived,
  recordFocusLeft,
  returnFocusToCursor,
  useCursorFocus,
  type CursorFocus,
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
 * level under it, row or cell has one. It is the grid's one tab stop, besides
 * the Retry button of a level that failed. It also carries out the grid's DOM
 * requests (`DomRequests`).
 */
const GridLevel = memo(function GridLevel({ path, depth, className, style }: GridLevelProps & GridRootProps) {
  const runtime = useGridRuntime();
  const view = useTopic(runtime, topics.level(path));
  const cursorFocus = useCursorFocus();
  const box = useRef<HTMLDivElement>(null);
  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => routePointerDown(runtime, event), [runtime]);
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => routeKeyDown(runtime, cursorFocus, event),
    [runtime, cursorFocus],
  );
  const onFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => recordFocusArrived(cursorFocus, event.currentTarget, event.target),
    [cursorFocus],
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
      tabIndex={isRoot ? 0 : undefined}
      ref={isRoot ? box : undefined}
      onPointerDown={isRoot ? onPointerDown : undefined}
      onKeyDown={isRoot ? onKeyDown : undefined}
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
 * cursor. The chevron never has focus: it leaves focus where it is in the
 * grid, and gives focus from outside the grid to the outermost box, so that
 * the next key is the grid's.
 */
function routePointerDown(runtime: ReactGridRuntime, event: PointerEvent<HTMLDivElement>): void {
  if (event.button !== 0) return;
  const box = event.currentTarget;
  const pressed = pressTargetOf(event.target, box);
  switch (pressed.kind) {
    case "expandChevron": {
      const isExpanded = runtime.read(topics.row(pressed.rowId))?.isDetailsExpanded ?? false;
      event.preventDefault();
      if (!box.contains(box.ownerDocument.activeElement)) box.focus({ preventScroll: true });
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

/**
 * The grid's one keyboard handler. It routes a key by what has focus and never
 * by what the key means to the cursor, which the core's key map says:
 *
 * - On the cursor's cell or row the key goes to the grid. Escape, when the
 *   key map does not use it, gives focus to the outermost box, and counts as
 *   used: a dialog around the grid stays open. On the box, Escape is the page's.
 *   A used key is prevented and still bubbles, so a host that listens for
 *   Escape itself asks `defaultPrevented`.
 * - On the box, Tab is the browser's, so it leaves the grid. A key that moves
 *   the cursor moves it, and focus goes back to the cursor. Every other key is
 *   left to the page, as is each key the grid does not use.
 * - On a level's Retry button, Enter and Space give focus to the box and fetch
 *   the level again.
 * - On anything else, such as a control a host draws in a cell, the key is that
 *   control's. An expand chevron takes no focus, so no key comes from one.
 */
function routeKeyDown(runtime: ReactGridRuntime, cursorFocus: CursorFocus, event: KeyboardEvent<HTMLDivElement>): void {
  if (event.nativeEvent.isComposing) return;
  const box = event.currentTarget;
  const target = keyTargetOf(event.target, box, cursorFocus.element);
  switch (target.kind) {
    case "cursor": {
      const isConsumed = sendKey(runtime, cursorFocus, event, "cursor");
      if (!isConsumed && event.key === "Escape") {
        event.preventDefault();
        box.focus({ preventScroll: true });
      }
      return;
    }
    case "box":
      if (event.key === "Tab") return;
      // A key can be used and leave the cursor where it is, as Page Down on the
      // last row does, and the grid then asks for no focus.
      if (sendKey(runtime, cursorFocus, event, "grid")) returnFocusToCursor(cursorFocus, box);
      return;
    case "levelStatusRetry":
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      // The button goes away while the level loads, and would take focus to the page.
      box.focus({ preventScroll: true });
      runtime.dispatch({ do: "refetch", path: target.path });
      return;
    case "none":
      return;
  }
}

/** Sends the key of `event`, pressed on `pressedOn`, to the grid. When the grid used it, which it returns, the browser does nothing more with it. */
function sendKey(
  runtime: ReactGridRuntime,
  cursorFocus: CursorFocus,
  event: KeyboardEvent<HTMLDivElement>,
  pressedOn: "cursor" | "grid",
): boolean {
  const reply = runtime.dispatch({
    do: "key",
    key: event.key,
    pressedOn,
    shift: event.shiftKey,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    meta: event.metaKey,
    rowsPerPage: rowsPerPageAt(cursorFocus.element),
  });
  const isConsumed = reply.ok && reply.consumed === true;
  if (isConsumed) event.preventDefault();
  return isConsumed;
}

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
        tabIndex={view.isCursor ? -1 : undefined}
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
 * It can take focus, and is no tab stop: the grid's outermost box is.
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
      tabIndex={-1}
      ref={view.isCursor ? cursorFocus.setCursorElement : undefined}
    >
      <div data-grid-part="cell-content">
        {column.renderCell({ value: view.value, row, column, path, activation: null })}
      </div>
    </div>
  );
}
