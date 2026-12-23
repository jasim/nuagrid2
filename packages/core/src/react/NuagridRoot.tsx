import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import {
  createLevelRow,
  hasLoaded,
  isFetching,
  LevelPath,
  RowId,
  type LevelRow,
  type WriteFailure,
} from "../core/shared";
import type { CursorLocation, GridCommand } from "../core/transition";
import { ListedRows } from "../core/listed-rows";
import { templateColumns } from "../column-preset/width";
import presetStyles from "../column-preset/column-preset.module.css";
import { topics, type LevelView } from "../selectors";
import type { ColumnSchema, LevelSchema } from "./schema";
import gridStyles from "./grid.module.css";
import { cn } from "./internal/class-names";
import { keyTargetOf, pressTargetOf, type KeyTarget } from "./internal/dom-targets";
import { pageRowCountAt } from "./internal/rows-per-page";
import {
  createCursorFocus,
  CursorFocusContext,
  DomRequests,
  recordFocusArrived,
  recordFocusLeft,
  returnFocusToCursor,
  returnFocusToGridOnRemoval,
  useCursorFocus,
  type CursorFocus,
} from "./dom-requests";
import { useGridRuntime, useTopic, type ReactGridRuntime } from "./grid-runtime";

type KeyCommand = Extract<GridCommand, { readonly do: "pressKey" }>;

/** A key as the `pressKey` command names it, before anyone says what it means. */
type PressedKey = Pick<KeyCommand, "key" | "hasShift" | "hasControl" | "hasAlt" | "hasMeta">;

/** A key the user pressed in the grid, as `interceptKey` is handed it. */
export type KeyPress = PressedKey & {
  /** What had keyboard focus: the cursor's cell or row, the grid's outermost box, or the Retry button of a level that failed. */
  readonly pressedOn: KeyCommand["pressedOn"] | "levelStatusRetry";
  /** Where the cursor is, whatever has focus. */
  readonly location: CursorLocation;
};

/**
 * A host's say in a key, before the grid's. "consumed" takes the key: the
 * browser's own action is prevented, and the grid does nothing with it. With
 * any other answer the grid goes on as if it had not asked.
 *
 * It is asked about every key pressed on the cursor's cell or row, on the
 * grid's outermost box, and on a Retry button; not about one pressed in a
 * control the host draws in a cell, nor while text is being composed, nor
 * about a `pressKey` command a script sends. An error it throws goes to the
 * runtime's `error` listeners, and the grid then uses the key as usual.
 *
 * Tab on the outermost box is how a keyboard user leaves the grid. A host that
 * takes it must give them another way out.
 */
export type KeyInterceptor = (keyPress: KeyPress) => "consumed" | void;

function formatLevelLabel(levelName: string): string {
  return levelName.length === 0 ? "" : levelName[0].toUpperCase() + levelName.slice(1);
}

export interface NuagridRootProps {
  /** Asked about each key before the grid uses it. */
  readonly interceptKey?: KeyInterceptor;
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
export function NuagridRoot({ interceptKey, className, style }: NuagridRootProps) {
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
        path={LevelPath.root(runtime.schema.rootLevelName)}
        depth={0}
        interceptKey={interceptKey}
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
 * Renders one grid level (either the root level or a nested detail level under
 * an expanded row). A nested level renders nothing—including its header—once it
 * finishes loading with zero rows and no error. Memoized so updates to the
 * parent row do not re-render child levels.
 *
 * The root level's outer container holds the grid's single pointer, keyboard,
 * and focus/blur handlers (no child level, row, or cell attaches handlers). It
 * is also the grid's only tab stop besides any level Retry buttons, and mounts
 * `<DomRequests>` to execute DOM focus and scroll notices.
 */
const GridLevel = memo(function GridLevel({
  path,
  depth,
  interceptKey,
  className,
  style,
}: GridLevelProps & NuagridRootProps) {
  const runtime = useGridRuntime();
  const view = useTopic(runtime, topics.level(path));
  const cursorFocus = useCursorFocus();
  const box = useRef<HTMLDivElement>(null);
  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => routePointerDown(runtime, event),
    [runtime],
  );
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => routeKeyDown(runtime, cursorFocus, interceptKey, event),
    [runtime, cursorFocus, interceptKey],
  );
  const onFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => recordFocusArrived(cursorFocus, event.currentTarget, event.target),
    [cursorFocus],
  );
  const onBlur = useCallback(
    (event: FocusEvent<HTMLDivElement>) => recordFocusLeft(cursorFocus, event.target),
    [cursorFocus],
  );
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
  return isRoot ? grid : <div data-grid-part="details-level">{grid}</div>;
});

/**
 * Single pointer-down handler attached to the grid's outer container.
 * - On a cell: dispatches a `"press"` command.
 * - On an expand chevron: toggles the row's details without moving the cursor.
 *   The chevron is not a tab stop, but a press would focus it, so this calls
 *   `preventDefault()` to keep focus where it is inside the grid, or moves
 *   focus to the outer container if focus was outside the grid.
 * - On a level's Retry button: dispatches `"refetchWhenShown"` without moving the cursor.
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
      runtime.dispatch({ do: "setDetailsExpanded", rowId: pressed.rowId, isExpanded: !isExpanded });
      return;
    }
    case "levelStatusRetry":
      runtime.dispatch({ do: "refetchWhenShown", path: pressed.path });
      return;
    case "cell":
      runtime.dispatch({ do: "press", ...pressed.coordinate });
      return;
    case "none":
      return;
  }
}

/**
 * Single keydown handler attached to the grid's outer container. The host's
 * `interceptKey` is asked first, and may take any of these but the last.
 * Routes events based on which element currently has focus (key-to-action
 * mappings live in `core/requests/key-map.ts`):
 *
 * - Focus on the cursor's cell or row: dispatches the key to the core. If the
 *   core does not consume Escape, moves focus to the outer container and calls
 *   `preventDefault()` so an enclosing dialog stays open (the event still
 *   bubbles, so host Escape listeners can check `event.defaultPrevented`).
 * - Focus on the outer container: lets Tab leave the grid normally. Dispatches
 *   other keys with `pressedOn: "grid"`; if the grid consumes a movement key,
 *   returns focus to the cursor's element. Unbound keys pass through to the page.
 * - Focus on a level's Retry button: Enter and Space move focus to the outer
 *   container and dispatch `"refetchWhenShown"`.
 * - Focus on anything else (for example, an interactive control rendered by the
 *   host inside a cell): ignores the event so that control handles its own keys.
 */
function routeKeyDown(
  runtime: ReactGridRuntime,
  cursorFocus: CursorFocus,
  interceptKey: KeyInterceptor | undefined,
  event: KeyboardEvent<HTMLDivElement>,
): void {
  if (event.nativeEvent.isComposing) return;
  const box = event.currentTarget;
  const target = keyTargetOf(event.target, box, cursorFocus.element);
  if (target.kind === "none") return;
  if (interceptKey && isTakenByHost(runtime, interceptKey, event, target.kind)) {
    event.preventDefault();
    return;
  }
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
      // If a movement key is consumed without moving the cursor (for example,
      // Page Down on the last row), the core emits no focus notice, so restore
      // focus to the cursor element here.
      if (sendKey(runtime, cursorFocus, event, "grid")) returnFocusToCursor(cursorFocus, box);
      return;
    case "levelStatusRetry":
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      // `returnFocusToGridOnRemoval` alone would not do: the button is not removed
      // when the fetch fails before React renders. The press moves focus either way.
      box.focus({ preventScroll: true });
      runtime.dispatch({ do: "refetchWhenShown", path: target.path });
      return;
  }
}

/** Asks the host's `interceptKey` about the key of `event`, pressed on `target`. A host that throws has not taken it. */
function isTakenByHost(
  runtime: ReactGridRuntime,
  interceptKey: KeyInterceptor,
  event: KeyboardEvent<HTMLDivElement>,
  target: Exclude<KeyTarget["kind"], "none">,
): boolean {
  const pressedOn = target === "box" ? "grid" : target;
  try {
    return interceptKey({ ...pressedKeyOf(event), pressedOn, location: runtime.read(topics.cursor()) }) === "consumed";
  } catch (error) {
    runtime.reportError(error);
    return false;
  }
}

function pressedKeyOf(event: KeyboardEvent): PressedKey {
  return {
    key: event.key,
    hasShift: event.shiftKey,
    hasControl: event.ctrlKey,
    hasAlt: event.altKey,
    hasMeta: event.metaKey,
  };
}

/** Dispatches a `"pressKey"` command for `event`, calls `preventDefault()` if consumed, and returns whether the grid consumed it. */
function sendKey(
  runtime: ReactGridRuntime,
  cursorFocus: CursorFocus,
  event: KeyboardEvent<HTMLDivElement>,
  pressedOn: "cursor" | "grid",
): boolean {
  const reply = runtime.dispatch({
    do: "pressKey",
    ...pressedKeyOf(event),
    pressedOn,
    pageRowCount: pageRowCountAt(cursorFocus.element),
  });
  const isConsumed = reply.ok && reply.isConsumed === true;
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
        {hasLoaded(view) ? `Couldn't refresh ${levelName}` : `Failed to load ${levelName}`}: {view.error.message}
      </span>
      <button type="button" data-grid-part="level-status-retry" ref={returnFocusToGridOnRemoval}>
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

      {view.detailPaths.map((detailPath) => (
        <GridLevel key={LevelPath.serialize(detailPath)} path={detailPath} depth={depth + 1} />
      ))}
    </>
  );
});

/**
 * Renders a single cell. Subscribes to its own cell topic for `value`,
 * `isCursor` and its write, and also re-renders with its parent row because
 * custom cell renderers receive the full row object. A failed save is said in the
 * cell's tooltip. Focusable programmatically
 * (`tabIndex={-1}`), but not a tab stop (the outer grid container is the tab stop).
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

  const { value, writeState, writeId } = view;
  return (
    <div
      role="gridcell"
      data-grid-part="cell"
      data-col-id={column.id}
      data-align={column.align ?? "left"}
      data-cell-status={writeState?.status ?? "none"}
      title={writeState && writeState.status !== "saving" ? sayFailure(writeState) : undefined}
      data-cursor={view.isCursor ? "true" : undefined}
      tabIndex={-1}
      ref={view.isCursor ? cursorFocus.setCursorElement : undefined}
    >
      <div data-grid-part="cell-content">
        {column.renderCell({ value, writeState, writeId, row, column, path, activation: null })}
      </div>
    </div>
  );
}

/** A failed save in words, with the reason when it has words of its own. */
function sayFailure({ status, reason }: WriteFailure): string {
  const failure = status === "refused" ? "Not saved" : "Couldn't confirm this was saved";
  const words = reason instanceof Error ? reason.message : reason;
  return typeof words === "string" && words !== "" ? `${failure}: ${words}` : failure;
}
