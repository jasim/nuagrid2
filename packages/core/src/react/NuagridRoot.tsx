import {
  createContext,
  memo,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type Dispatch,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
} from "react";
import {
  canHighlightCellRange,
  canHoldCursor,
  createDraftLevelRow,
  createLevelRow,
  hasLoaded,
  isEmptyCellValue,
  isFetching,
  isNodeBackedLevelRow,
  LevelPath,
  RowId,
  toggleSortInQuery,
  type CellCoordinate,
  type ColId,
  type LevelRow,
  type Query,
} from "../core/shared";
import type { CursorLocation, GridCommand, GridReply } from "../core/transition";
import { EllipsisVertical } from "lucide-react";
import type { ColumnWidths } from "../column-preset/column-sizing";
import { frozenColumnOf, levelWidthLimits, templateColumns } from "../column-preset/width";
import presetStyles from "../column-preset/column-preset.module.css";
import { topics, type LevelView, type RowView } from "../selectors";
import { CellEditorOverlay } from "./CellEditorOverlay";
import {
  ColumnMenu,
  HeaderMenuButtonContext,
  type ColumnMenuContentRenderer,
  type ColumnMenuState,
} from "./ColumnMenu";
import {
  ColumnWidthsContext,
  dragColumnEdge,
  fitColumnToContent,
  type ColumnWidthsByLevelName,
  type ColumnWidthsListener,
} from "./column-resize";
import { CellMenu, type CellMenuItemsRenderer, type CellMenuState } from "./CellMenu";
import { copyCells, pasteFromClipboard, type PlacedPaste } from "./clipboard";
import { cellTextAttributes, cellTextOf } from "./cells/CellText";
import {
  hasExpansionControl,
  rowSelectorOf,
  verticalAlignOf,
  type ColumnSchema,
  type LevelSchema,
  type VerticalAlign,
} from "./schema";
import gridStyles from "./grid.module.css";
import { cn } from "./internal/class-names";
import { formatFailure, formatLevelLabel } from "./internal/labels";
import {
  findGridCellElement,
  isInCellEditor,
  headerMenuButtonOf,
  isInLinkOrControl,
  outermostBoxOf,
  keyTargetOf,
  pressTargetOf,
  type KeyTarget,
  type PressTarget,
} from "./internal/dom-targets";
import { RowViewport, RowViewportContext } from "./internal/row-viewport";
import { pageRowCountAt, type PageDirection } from "./internal/rows-per-page";
import {
  commitEditLeftByFocus,
  createCursorFocus,
  CursorFocusContext,
  DomRequests,
  focusCellEditor,
  focusCursorElement,
  openEditIdOf,
  recordFocusArrived,
  recordFocusLeft,
  returnFocusToCursor,
  returnFocusToGridOnRemoval,
  useCursorFocus,
  type CursorFocus,
} from "./dom-requests";
import { useGridRuntime, useTopic, type ReactGridRuntime } from "./grid-runtime";
import { LevelRows, type RowPlace } from "./LevelRows";
import { canShowRangeSum, RangeSum } from "./RangeSum";
import { LevelSelectorCell, RowSelectorCell, selectLevelByPress } from "./RowSelectorCell";

type KeyCommand = Extract<GridCommand, { readonly do: "pressKey" }>;

/** A key as the `pressKey` command names it, before anyone says what it means. */
type PressedKey = Pick<KeyCommand, "key" | "hasShift" | "hasControl" | "hasAlt" | "hasMeta">;

/** A key the user pressed in the grid, as `interceptKey` is handed it. */
export type KeyPress = PressedKey & {
  /** What had keyboard focus: the cursor's cell or row, the grid's outermost box, or the Retry button of a level that failed. */
  readonly pressedOn: Exclude<KeyCommand["pressedOn"], "editor"> | "levelStatusRetry";
  /** Where the cursor is, whatever has focus. */
  readonly location: CursorLocation;
};

/**
 * A host's say in a key, before the grid's. "consumed" takes the key: the
 * browser's own action is prevented, and the grid does nothing with it. With
 * any other answer the grid goes on as if it had not asked.
 *
 * It is asked about every key pressed on the cursor's cell or row, on the
 * grid's outermost box, and on a Retry button; not about one pressed in an open
 * cell editor or in a control the host draws in a cell, nor while text is being composed, nor
 * about a `pressKey` command a script sends. An error it throws goes to the
 * runtime's `error` listeners, and the grid then uses the key as usual.
 *
 * Tab on the outermost box is how a keyboard user leaves the grid. A host that
 * takes it must give them another way out.
 */
export type KeyInterceptor = (keyPress: KeyPress) => "consumed" | void;

/**
 * How rows are drawn. In `"tabular"` the cells of a row stand side by side under the column
 * headers. In `"cards"`, for a narrow screen, they stand under each other, each with its column's name.
 */
export type GridPresentation = "tabular" | "cards";

const PresentationContext = createContext<GridPresentation>("tabular");

export interface NuagridRootProps {
  /**
   * How rows are drawn: `"tabular"`, the default, or `"cards"`. The host decides, by the width of its
   * page or by what the user chose, and may change it at any time: the cursor, the expanded rows and an open editor stay.
   * Cards have no column headers and no sums of highlighted cells. A column's `cardPlace` puts it on the card's first line.
   */
  readonly presentation?: GridPresentation;
  /** Asked about each key before the grid uses it. */
  readonly interceptKey?: KeyInterceptor;
  /** Told of each paste once its cells are written, with the text that did not go in. Without it nobody tells the user what was skipped. */
  readonly onPasted?: (placed: PlacedPaste) => void;
  /** Draws the host's own items in the menu that a right click on a cell opens, below "Copy" and "Copy with headers". */
  readonly renderCellMenuItems?: CellMenuItemsRenderer;
  /**
   * Draws the host's own part of a column's menu, below the two sorts, such as a form that
   * filters by the column. A column has a menu when it `isSortable`. Alt+Down on one of its
   * cells opens it. With this function its header has a button for it too.
   */
  readonly renderColumnMenuContent?: ColumnMenuContentRenderer;
  /** The widths that people gave columns earlier, by level name. Read once, when the grid is first drawn. */
  readonly initialColumnWidths?: ColumnWidthsByLevelName;
  /** Told of each finished change of a width, with every width that people gave columns of that level name. */
  readonly onColumnWidthsChange?: ColumnWidthsListener;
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
export function NuagridRoot({
  presentation = "tabular",
  interceptKey,
  onPasted,
  renderCellMenuItems,
  renderColumnMenuContent,
  initialColumnWidths = {},
  onColumnWidthsChange,
  className,
  style,
}: NuagridRootProps) {
  const runtime = useGridRuntime();
  const [cursorFocus] = useState(createCursorFocus);
  const [rowViewport] = useState(() => new RowViewport());
  const [cellMenu, setCellMenu] = useState<CellMenuState | null>(null);
  const [columnMenu, setColumnMenu] = useState<ColumnMenuState | null>(null);
  const [columnWidths, setColumnWidths] = useState(initialColumnWidths);
  // Replaces the widths of one level name and keeps the objects of the others. `GridLevel` is memoized,
  // so a level whose widths are still the same object does not render.
  const setWidthsInLevels = useCallback<ColumnWidthsListener>(
    (levelName, widths) => setColumnWidths((all) => ({ ...all, [levelName]: widths })),
    [],
  );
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
      <RowViewportContext.Provider value={runtime.mountedRows === "reported" ? rowViewport : null}>
        <HeaderMenuButtonContext.Provider value={renderColumnMenuContent !== undefined}>
          <ColumnWidthsContext.Provider value={columnWidths}>
            <PresentationContext.Provider value={presentation}>
              <GridLevel
                path={LevelPath.root(runtime.schema.rootLevelName)}
                depth={0}
                interceptKey={interceptKey}
                reportPasted={onPasted}
                openCellMenu={setCellMenu}
                setColumnMenu={setColumnMenu}
                draggedWidths={columnWidths[runtime.schema.rootLevelName]}
                columnWidths={columnWidths}
                setWidthsInLevels={setWidthsInLevels}
                reportColumnWidths={onColumnWidthsChange}
                className={className}
                style={style}
              />
            </PresentationContext.Provider>
          </ColumnWidthsContext.Provider>
        </HeaderMenuButtonContext.Provider>
        {cellMenu ? (
          <CellMenu
            menu={cellMenu}
            renderItems={renderCellMenuItems}
            close={() => setCellMenu({ ...cellMenu, isOpen: false })}
          />
        ) : null}
        {columnMenu ? (
          <ColumnMenu
            menu={columnMenu}
            renderContent={renderColumnMenuContent}
            close={() => setColumnMenu({ ...columnMenu, isOpen: false })}
            focusAfterClose={() => cursorFocus.element ?? outermostBoxOf(columnMenu.anchor)}
          />
        ) : null}
      </RowViewportContext.Provider>
    </CursorFocusContext.Provider>
  );
}

type GridLevelProps = {
  readonly path: LevelPath;
  readonly depth: number;
  /** How tall a nested level is drawn while it loads its first rows, at the least. */
  readonly loadingHeight?: number;
  /** The widths that people gave the columns of this level, and `undefined` if they gave none. */
  readonly draggedWidths: ColumnWidths | undefined;
};

/**
 * What only the root level is given.
 *
 * `columnWidths` has the widths of all levels, and `draggedWidths` above only those of one. The root
 * needs all of them because its handlers receive the press on a column's edge in any level. The drag
 * changes one width of the pressed level and keeps the widths of its other columns.
 *
 * `reportPasted` is the host's `onPasted`, and `reportColumnWidths` its
 * `onColumnWidthsChange`; an `on…` prop here would read as a handler of the level (check 16).
 */
type RootLevelProps = Pick<NuagridRootProps, "interceptKey" | "className" | "style"> & {
  readonly reportPasted?: NuagridRootProps["onPasted"];
  readonly openCellMenu?: (menu: CellMenuState) => void;
  readonly setColumnMenu?: SetColumnMenu;
  readonly columnWidths?: ColumnWidthsByLevelName;
  readonly setWidthsInLevels?: ColumnWidthsListener;
  readonly reportColumnWidths?: ColumnWidthsListener;
};

type SetColumnMenu = Dispatch<SetStateAction<ColumnMenuState | null>>;

/**
 * Reads the widths of all levels from the context, and passes a nested `GridLevel` only its own.
 *
 * It is a component of its own so that dragging a column stays fast when hundreds of levels are
 * open. Each pointer move of a drag changes the value of the context, and React then renders every
 * component that reads the context, even a memoized one. If `GridLevel` read it, dragging a column
 * of the orders would render the lines of every order, with all their header cells.
 *
 * Here only this small component renders in each open level. `GridLevel` is memoized and does not
 * read the context, so React compares its props. In a level of another name `draggedWidths` is the
 * same object as before, and React skips that `GridLevel` and everything in it.
 */
const NestedGridLevel = memo(function NestedGridLevel(props: Omit<GridLevelProps, "draggedWidths">) {
  const columnWidths = useContext(ColumnWidthsContext);
  return <GridLevel {...props} draggedWidths={columnWidths[LevelPath.levelName(props.path)]} />;
});

/**
 * Renders one grid level (either the root level or a nested detail level under
 * an expanded row). A nested level renders nothing—including its header—once it
 * finishes loading with zero rows and no error, unless it was sorted or filtered since it
 * opened: what filters it stands in its header. Memoized so updates to the
 * parent row do not re-render child levels.
 *
 * The root level's outer container holds the grid's single mouse, keyboard,
 * clipboard, and focus/blur handlers (no child level, row, or cell attaches handlers). It
 * is also the grid's only tab stop besides any level Retry buttons, and mounts
 * `<DomRequests>` to execute DOM focus and scroll notices.
 */
const GridLevel = memo(function GridLevel({
  path,
  depth,
  loadingHeight,
  draggedWidths,
  interceptKey,
  reportPasted,
  openCellMenu,
  setColumnMenu,
  columnWidths = {},
  setWidthsInLevels,
  reportColumnWidths,
  className,
  style,
}: GridLevelProps & RootLevelProps) {
  const runtime = useGridRuntime();
  const view = useTopic(runtime, topics.level(path));
  const cursorFocus = useCursorFocus();
  const rowViewport = useContext(RowViewportContext);
  const presentation = useContext(PresentationContext);
  const box = useRef<HTMLDivElement>(null);
  const firstPress = useRef<PressTarget>(null);
  /** The cell the button went down on, until it is released. It is kept by its ids, because its row may be unmounted during the drag. */
  const draggedFrom = useRef<CellCoordinate>(null);
  const onMouseDown = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const pressed = pressedBy(event, firstPress.current);
      firstPress.current = pressed;
      routeMouseDown(runtime, cursorFocus, event, pressed);
      if (event.button !== 0 || pressed.kind !== "cell") return;
      draggedFrom.current = pressed.coordinate;
      // On the document, because the button may be released outside the grid.
      event.currentTarget.ownerDocument.addEventListener("mouseup", () => (draggedFrom.current = null), { once: true });
    },
    [runtime, cursorFocus],
  );
  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const pressed = pressTargetOf(event.target, event.currentTarget);
      if (pressed.kind !== "columnEdge" || event.button !== 0) return;
      dragColumnEdge(event, pressed, columnWidths, setWidthsInLevels, reportColumnWidths);
    },
    [columnWidths, setWidthsInLevels, reportColumnWidths],
  );
  const onDoubleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const pressed = pressTargetOf(event.target, event.currentTarget);
      if (pressed.kind !== "columnEdge") return;
      const widths = fitColumnToContent(runtime.schema, event.currentTarget, pressed, columnWidths);
      setWidthsInLevels?.(LevelPath.levelName(pressed.path), widths);
      reportColumnWidths?.(LevelPath.levelName(pressed.path), widths);
    },
    [runtime, columnWidths, setWidthsInLevels, reportColumnWidths],
  );
  const onMouseOver = useCallback(
    (event: MouseEvent<HTMLDivElement>) => extendRangeByDrag(runtime, event, draggedFrom.current),
    [runtime],
  );
  const onClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const pressed = pressTargetOf(event.target, event.currentTarget);
      if (pressed.kind === "headerMenuButton") toggleColumnMenu(runtime, cursorFocus, event, pressed, setColumnMenu);
      else activateRowByPress(runtime, event, pressed);
    },
    [runtime, cursorFocus, setColumnMenu],
  );
  const onContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>) => openMenuOfCell(runtime, cursorFocus, event, openCellMenu),
    [runtime, cursorFocus, openCellMenu],
  );
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) =>
      routeKeyDown(runtime, cursorFocus, rowViewport, interceptKey, setColumnMenu, event),
    [runtime, cursorFocus, rowViewport, interceptKey, setColumnMenu],
  );
  const onCopy = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      if (isOnCursorCell(cursorFocus, event) && !isTextMarkedIn(cursorFocus.element)) {
        if (copyCells(runtime, { hasHeaders: false })) event.preventDefault();
      }
    },
    [runtime, cursorFocus],
  );
  const onPaste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      if (isOnCursorCell(cursorFocus, event)) pasteFromClipboard(runtime, event, reportPasted);
    },
    [runtime, cursorFocus, reportPasted],
  );
  const onFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => recordFocusArrived(cursorFocus, event.currentTarget, event.target),
    [cursorFocus],
  );
  const onBlur = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      recordFocusLeft(cursorFocus, event.target);
      commitEditLeftByFocus(runtime, cursorFocus, event);
    },
    [runtime, cursorFocus],
  );
  const levelSchema: LevelSchema | undefined = runtime.schema.levels[LevelPath.levelName(path)];
  const isTabular = presentation === "tabular";
  const frozenColumn = isTabular && levelSchema ? frozenColumnOf(levelSchema.columns, draggedWidths) : null;
  const frozenColId = frozenColumn?.colId;
  const renderRow = useCallback(
    (rowId: RowId, place: RowPlace) => (
      <GridRow
        key={RowId.serialize(rowId)}
        levelSchema={levelSchema}
        path={path}
        depth={depth}
        rowId={rowId}
        frozenColId={frozenColId}
        {...place}
      />
    ),
    [levelSchema, path, depth, frozenColId],
  );
  const isRoot = depth === 0;
  // A level that has ended has no view, and is about to be unmounted.
  if (!levelSchema || !view) return null;
  if (!isRoot && hasLoaded(view) && !view.error && view.rowCount === 0 && view.hasInitialQuery) return null;

  // A browser counts the rows by itself where all of them are on the page.
  const isEveryRowMounted = runtime.mountedRows === "all";
  const { minimumWidth, maximumWidth } = levelWidthLimits(levelSchema.columns, draggedWidths);
  const rowSelector = rowSelectorOf(levelSchema);
  const gridStyle = {
    "--nua-grid-template-columns": templateColumns(levelSchema.columns, draggedWidths),
    "--nua-grid-minimum-width": `${minimumWidth}px`,
    "--nua-grid-maximum-width": maximumWidth === "none" ? "none" : `${maximumWidth}px`,
    "--nua-grid-frozen-column-width": `${frozenColumn?.width ?? 0}px`,
    ...style,
  } as CSSProperties;

  const grid = (
    <div
      role={hasExpansionControl(levelSchema) ? "treegrid" : "grid"}
      className={cn(
        gridStyles.root,
        !isEveryRowMounted && gridStyles.mountsRowsInView,
        presetStyles.presetGrid,
        isRoot && isTabular && canShowRangeSum(runtime) && presetStyles.hasRoomForRangeSum,
        className,
      )}
      style={gridStyle}
      data-testid={isRoot ? "grid" : undefined}
      data-grid-path={LevelPath.serialize(path)}
      data-grid-level={levelSchema.name}
      data-grid-depth={String(depth)}
      data-grid-presentation={presentation}
      data-has-row-selector={rowSelector ? "true" : undefined}
      data-interaction-mode={runtime.interactionMode}
      aria-multiselectable={canSelectSeveral(runtime)}
      aria-busy={isFetching(view) ? true : undefined}
      data-rows-of-old-query-or-page={view.areRowsOfOldQueryOrPage ? "true" : undefined}
      aria-rowcount={isEveryRowMounted ? undefined : view.rowCount}
      tabIndex={isRoot ? 0 : undefined}
      ref={isRoot ? box : undefined}
      onMouseDown={isRoot ? onMouseDown : undefined}
      onPointerDown={isRoot ? onPointerDown : undefined}
      onDoubleClick={isRoot ? onDoubleClick : undefined}
      onMouseOver={isRoot ? onMouseOver : undefined}
      onClick={isRoot ? onClick : undefined}
      onContextMenu={isRoot ? onContextMenu : undefined}
      onKeyDownCapture={isRoot ? keepComposingKeyFromEditor : undefined}
      onKeyDown={isRoot ? onKeyDown : undefined}
      onCopy={isRoot ? onCopy : undefined}
      onPaste={isRoot ? onPaste : undefined}
      onFocus={isRoot ? onFocus : undefined}
      onBlur={isRoot ? onBlur : undefined}
    >
      <div role="rowgroup" data-grid-part="header">
        {!isRoot ? (
          <div data-grid-part="level-label-row">
            <div data-grid-part="level-label-cell" className={presetStyles.levelLabelCell}>
              <div data-grid-part="cell-content" className={presetStyles.levelLabelContent}>
                <span className={presetStyles.levelLabelText}>{formatLevelLabel(levelSchema)}</span>
                {levelSchema.renderLabelLink?.({ path })}
              </div>
            </div>
          </div>
        ) : null}
        {isTabular ? (
          <div role="row" data-grid-part="header-row">
            {rowSelector ? <LevelSelectorCell rowSelector={rowSelector} path={path} /> : null}
            {levelSchema.columns.map((column) => (
              <HeaderCell key={column.id} column={column} isFrozen={column.id === frozenColId} query={view.query} />
            ))}
          </div>
        ) : null}
      </div>

      <div role="rowgroup" data-grid-part="body">
        <LevelStatusBand levelLabel={formatLevelLabel(levelSchema)} view={view} />
        <LevelRows
          path={path}
          areDetailsExpandedByDefault={view.areDetailsExpandedByDefault}
          areSiblingsNumbered={hasExpansionControl(levelSchema)}
          renderRow={renderRow}
        />
      </div>
      {isTabular ? <RangeSum path={path} levelSchema={levelSchema} frozenColId={frozenColId} /> : null}
      {isRoot ? <DomRequests box={box} /> : null}
    </div>
  );
  if (isRoot) return grid;
  const minHeight = view.status === "initialLoading" ? loadingHeight : undefined;
  return (
    <div data-grid-part="details-level" style={minHeight ? { minHeight } : undefined}>
      {grid}
    </div>
  );
});

/** Whether more than one row or cell can be selected at once, which is what `aria-multiselectable` says. */
function canSelectSeveral(runtime: ReactGridRuntime): boolean {
  return runtime.rowSelection === "multiple" || canHighlightCellRange(runtime);
}

/**
 * The header of a column. Where the column `isSortable`, it shows which way the
 * level is sorted by it, and its rank where the level is sorted by several: by the
 * query asked for, so the arrow turns at the press and not when the rows come. The
 * grid's mouse handler finds it by `data-sortable`. Its tooltip is the column's name,
 * which the column may be too narrow to show whole. The button opens the column's menu, and
 * is there when the host has something to put in it. It is not a tab stop, and neither is the
 * handle on the column's edge, which is for the pointer alone.
 *
 * Memoized because, while a column is dragged, each pointer move renders every open level of that
 * name. The new width is in the style of the level's element, and the props of the header cells stay
 * the same, so React skips all the header cells.
 */
const HeaderCell = memo(function HeaderCell({
  column,
  isFrozen,
  query,
}: {
  readonly column: ColumnSchema;
  readonly isFrozen: boolean;
  readonly query: Query;
}) {
  const hasMenuButton = useContext(HeaderMenuButtonContext) && column.isSortable;
  const sort = (column.isSortable && query.sort) || [];
  const index = sort.findIndex(({ colId }) => colId === column.id);
  const direction = sort[index]?.direction;
  return (
    <div
      role="columnheader"
      data-grid-part="header-cell"
      data-col-id={column.id}
      data-frozen={isFrozen ? "true" : undefined}
      data-align={column.align ?? "left"}
      data-sortable={column.isSortable ? "true" : undefined}
      aria-sort={column.isSortable ? (direction ?? "none") : undefined}
      title={column.name}
    >
      <span data-grid-part="cell-content">
        <span data-grid-part="header-label">{column.name}</span>
        {direction ? (
          <span data-grid-part="header-sort-indicator" aria-hidden="true">
            {direction === "ascending" ? "▲" : "▼"}
            {sort.length > 1 ? index + 1 : null}
          </span>
        ) : null}
      </span>
      {hasMenuButton ? (
        <button
          type="button"
          tabIndex={-1}
          data-grid-part="header-menu-button"
          aria-label={`${column.name} menu`}
          aria-haspopup="dialog"
          aria-keyshortcuts="Alt+ArrowDown"
        >
          <EllipsisVertical aria-hidden="true" size={14} />
        </button>
      ) : null}
      <span aria-hidden="true" data-grid-part="column-resize-handle" className={presetStyles.columnResizeHandle} />
    </div>
  );
});

/**
 * What `event` presses. The second press of a double press is on what the first was
 * on, whatever is under the pointer by then: the first may move the rows, as when
 * it takes the cursor from a row that was listed only for the cursor.
 */
function pressedBy(event: MouseEvent<HTMLDivElement>, firstPress: PressTarget | null): PressTarget {
  return event.detail === 2 && firstPress ? firstPress : pressTargetOf(event.target, event.currentTarget);
}

/**
 * Brings focus to the outermost box after a press on a control in the grid, unless it is in
 * the grid already, so that the next key is the grid's. The box draws a frame when it is
 * focused by key, and `focusVisible` says that it was not: a browser takes a focus set by
 * code for one by key when nothing had focus before.
 */
function focusBoxByPress(box: HTMLElement): void {
  if (!box.contains(box.ownerDocument.activeElement)) box.focus({ preventScroll: true, focusVisible: false });
}

/**
 * Single mouse-down handler attached to the grid's outer container. It is
 * `mousedown` and not `pointerdown`, which does not count clicks: a double press
 * needs no second handler.
 * - On a cell with Ctrl or Cmd: selects or deselects its row, and the cursor and the focus
 *   stay, as for a control at the row's start. On a link it is the browser's, which opens
 *   it in a tab. When the row cannot be selected it is a press without the key.
 * - On a cell with Shift: dispatches `"extendRange"`, and `preventDefault()` keeps
 *   the browser from marking the text up to there. When that is refused, as with
 *   the cursor in another level or in a grid without ranges, it is a press without Shift.
 * - On a cell in a grid of `interactionMode: "row"`: presses its row (`pressRow`).
 * - On a cell: dispatches a `"press"` command. The browser would then focus the
 *   cell, so while an edit is open after the press (the press opened it, or was
 *   refused because the editor holds text that cannot be parsed) this calls
 *   `preventDefault()`, and focus is in the editor.
 * - On an expand chevron: toggles the rows under the row, or where it has none, its
 *   details, as Space on that cell does. The cursor stays, unless its row is hidden.
 *   The chevron is not a tab stop, but a press would focus it, so this calls
 *   `preventDefault()` to keep focus where it is inside the grid, or moves
 *   focus to the outer container if focus was outside the grid.
 * - On a level's Retry button: dispatches `"refetchWhenShown"` without moving the cursor.
 * - On the control at the start of a row or of a level's header: selects or deselects rows.
 *   Focus stays where it is or goes to the outer container, as for a chevron.
 * - On the header of a sortable column: asks for the level's rows in the next sort, with
 *   Shift beside the columns that it is sorted by already.
 *   Focus stays where it is or goes to the outer container, as for a chevron, so the
 *   user goes on in the cursor's cell.
 * - On the button in a header: nothing, and the focus stays where it is. The click opens the menu.
 * - On the edge of a column: nothing either. `onPointerDown` began the drag.
 */
function routeMouseDown(
  runtime: ReactGridRuntime,
  cursorFocus: CursorFocus,
  event: MouseEvent<HTMLDivElement>,
  pressed: PressTarget,
): void {
  if (event.button !== 0 || isMenuPressOnMac(event)) return;
  const box = event.currentTarget;
  switch (pressed.kind) {
    case "expandChevron": {
      const { rowId } = pressed;
      const row = runtime.read(topics.row(rowId));
      event.preventDefault();
      focusBoxByPress(box);
      if (row?.canExpandRow) runtime.dispatch({ do: "setRowExpanded", rowId, isExpanded: !row.isRowExpanded });
      else runtime.dispatch({ do: "setDetailsExpanded", rowId, isExpanded: !row?.isDetailsExpanded });
      return;
    }
    case "levelStatusRetry":
      runtime.dispatch({ do: "refetchWhenShown", path: pressed.path });
      return;
    case "rowSelector":
    case "levelSelector":
      event.preventDefault();
      focusBoxByPress(box);
      if (pressed.kind === "levelSelector") selectLevelByPress(runtime, pressed.path);
      else runtime.dispatch({ do: "toggleRowSelected", rowId: pressed.rowId, hasShift: event.shiftKey });
      return;
    case "sortableHeader": {
      const level = runtime.read(topics.level(pressed.path));
      event.preventDefault();
      focusBoxByPress(box);
      if (!level) return;
      const otherColumns = event.shiftKey ? "kept" : "dropped";
      void runtime.setQuery(pressed.path, toggleSortInQuery(level.query, pressed.colId, otherColumns));
      return;
    }
    case "cell": {
      if (runtime.interactionMode === "row") {
        pressRow(runtime, event, pressed.coordinate.rowId);
        return;
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !isInLinkOrControl(event.target) &&
        runtime.dispatch({
          do: "toggleRowSelected",
          rowId: pressed.coordinate.rowId,
          hasShift: event.shiftKey,
        }).ok
      ) {
        event.preventDefault();
        focusBoxByPress(box);
        return;
      }
      if (event.shiftKey && runtime.dispatch({ do: "extendRange", ...pressed.coordinate }).ok) {
        event.preventDefault();
        return;
      }
      const reply = runtime.dispatch({ do: "press", ...pressed.coordinate, isDouble: event.detail === 2 });
      if (openEditIdOf(runtime) !== undefined) event.preventDefault();
      if (isEditUnparsed(reply)) focusCellEditor(cursorFocus);
      return;
    }
    case "headerMenuButton":
      // The focus stays where it is, which may be in the open menu: if it left, the menu would
      // close, and the click would open it again.
      event.preventDefault();
      return;
    case "columnEdge":
      // The browser would mark text during the drag, and take the focus from the cursor's cell.
      event.preventDefault();
      return;
    case "none":
      return;
  }
}

/**
 * A press on a row of a grid of `interactionMode: "row"`. Ctrl or Cmd takes the one row in
 * or out. With Shift, `preventDefault()` keeps the browser from
 * marking the text up to there. Focus goes to the row by the press itself.
 */
function pressRow(runtime: ReactGridRuntime, event: MouseEvent<HTMLDivElement>, rowId: RowId): void {
  const hasShift = event.shiftKey;
  if (hasShift) event.preventDefault();
  if (event.ctrlKey || event.metaKey) runtime.dispatch({ do: "toggleRowSelected", rowId, hasShift });
  else runtime.dispatch({ do: "pressRow", rowId, hasShift });
}

/** Whether `event` opens a menu, as the right button does. On a Mac that is Ctrl with the left button, and the browser tells of the press before the menu. */
function isMenuPressOnMac({ button, ctrlKey }: MouseEvent): boolean {
  return button === 0 && ctrlKey && navigator.platform.startsWith("Mac");
}

/**
 * Extends the range to the cell under the pointer while the button that went down
 * on `draggedFrom` is held. Nothing is sent until the pointer comes to another
 * cell, so the user can mark part of the text in one. From then on the text that
 * the browser marks is unmarked. A press that opened an editor drags no range. In a
 * grid without ranges the browser marks text over the cells, as on any page.
 */
function extendRangeByDrag(
  runtime: ReactGridRuntime,
  event: MouseEvent<HTMLDivElement>,
  draggedFrom: CellCoordinate | null,
): void {
  if (!canHighlightCellRange(runtime)) return;
  // A browser that drags a link out of the cell tells of no release, and then `buttons` says it.
  if (draggedFrom === null || event.buttons !== 1 || openEditIdOf(runtime) !== undefined) return;
  const over = pressTargetOf(event.target, event.currentTarget);
  if (over.kind !== "cell") return;
  const { rowId, colId } = over.coordinate;
  const cursor = runtime.read(topics.cursor());
  if (cursor.at !== "cell" || (cursor.rowId === rowId && cursor.colId === colId)) return;
  runtime.dispatch({ do: "extendRange", rowId, colId });
  event.currentTarget.ownerDocument.getSelection()?.removeAllRanges();
}

/**
 * Opens the row of the cell that was pressed, in a level whose `activatesRowsOn`
 * includes `"press"`. It is on `click`, when the button is released: when it goes
 * down it may begin a range or mark text, which open nothing. Neither does a press
 * with a modifier key, one that opened an editor, or one on a link or a control. A
 * drag over several cells ends in no click on a cell. The core refuses a row that
 * cannot be opened.
 */
function activateRowByPress(runtime: ReactGridRuntime, event: MouseEvent<HTMLDivElement>, pressed: PressTarget): void {
  const box = event.currentTarget;
  if (pressed.kind !== "cell" || isInLinkOrControl(event.target)) return;
  const { rowId } = pressed.coordinate;
  const levelSchema = runtime.schema.levels[LevelPath.levelName(RowId.levelPath(rowId))];
  if (!levelSchema?.options.activatesRowsOn?.includes("press")) return;
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
  if (openEditIdOf(runtime) !== undefined || isTextMarkedIn(findGridCellElement(box, pressed.coordinate))) return;
  runtime.dispatch({ do: "activateRow", rowId });
}

/**
 * Opens the menu of the column whose header button was pressed, or closes it when it is open
 * there. It is on `click`, because the menu would take the rest of the press for one outside it.
 * An open edit is saved first, and the menu stays closed while its text cannot be parsed.
 */
function toggleColumnMenu(
  runtime: ReactGridRuntime,
  cursorFocus: CursorFocus,
  event: MouseEvent<HTMLDivElement>,
  { path, colId }: Extract<PressTarget, { kind: "headerMenuButton" }>,
  setColumnMenu: SetColumnMenu | undefined,
): void {
  const editId = openEditIdOf(runtime);
  if (editId !== undefined && isEditUnparsed(runtime.commitEdit(editId))) {
    focusCellEditor(cursorFocus);
    return;
  }
  const column = sortableColumnAt(runtime, path, colId);
  const anchor = headerMenuButtonOf(event.target);
  if (!column || !anchor) return;
  setColumnMenu?.((menu) =>
    menu?.isOpen && menu.path === path && menu.column === column
      ? { ...menu, isOpen: false }
      : { isOpen: true, path, column, anchor },
  );
}

/** The column `colId` of the level at `path`, if the level can be sorted by it and the column so has a menu. */
function sortableColumnAt(runtime: ReactGridRuntime, path: LevelPath, colId: ColId): ColumnSchema | undefined {
  const { columns } = runtime.schema.levels[LevelPath.levelName(path)];
  return columns.find(({ id, isSortable }) => id === colId && isSortable);
}

/**
 * Opens the menu of the cursor's column at the cursor's cell, whose header may be out of view.
 * Returns whether the column has one.
 */
function openMenuOfCursorColumn(
  runtime: ReactGridRuntime,
  cursorFocus: CursorFocus,
  setColumnMenu: SetColumnMenu | undefined,
): boolean {
  const cursor = runtime.read(topics.cursor());
  const anchor = cursorFocus.element;
  if (cursor.at !== "cell" || !anchor) return false;
  const path = RowId.levelPath(cursor.rowId);
  const column = sortableColumnAt(runtime, path, cursor.colId);
  if (column) setColumnMenu?.({ isOpen: true, path, column, anchor });
  return column !== undefined;
}

/**
 * Opens the menu of the cell that `event` is on, in place of the browser's. A cell in
 * the range keeps the range, and in a grid of `interactionMode: "row"` a selected row keeps the
 * selection. Any other first gets the cursor, as by a press, and the menu stays closed
 * when that is refused, as when the open editor holds text that cannot be parsed.
 *
 * The browser's own menu opens on anything else, such as a header or an open editor, and
 * on a cell that is pressed long by touch, which is how text is marked there.
 */
function openMenuOfCell(
  runtime: ReactGridRuntime,
  cursorFocus: CursorFocus,
  event: MouseEvent<HTMLDivElement>,
  openCellMenu: ((menu: CellMenuState) => void) | undefined,
): void {
  if ((event.nativeEvent as PointerEvent).pointerType === "touch" || isInCellEditor(event.target)) return;
  const pressed = pressTargetOf(event.target, event.currentTarget);
  if (pressed.kind !== "cell") return;
  const { rowId, colId } = pressed.coordinate;
  const isRowList = runtime.interactionMode === "row";
  const isCopiedAlready = isRowList
    ? runtime.read(topics.row(rowId))?.isSelected
    : runtime.read(topics.cell(rowId, colId))?.isInRange;
  if (isCopiedAlready) {
    // The browser took focus from the cursor's cell when the button went down here.
    focusCursorElement(cursorFocus);
  } else {
    const reply = isRowList
      ? runtime.dispatch({ do: "pressRow", rowId, hasShift: false })
      : runtime.dispatch({ do: "moveCursor", to: { rowId, colId }, scroll: "keep" });
    if (isEditUnparsed(reply)) {
      event.preventDefault();
      focusCellEditor(cursorFocus);
    }
    if (!reply.ok) return;
  }
  const path = RowId.levelPath(rowId);
  const column = runtime.schema.levels[LevelPath.levelName(path)].columns.find(({ id }) => id === colId);
  const view = runtime.read(topics.row(rowId));
  if (!column || !view) return;
  event.preventDefault();
  const { clientX: x, clientY: y } = event;
  openCellMenu?.({ isOpen: true, x, y, path, row: levelRowOf(rowId, view), column });
}

/**
 * Stops a key pressed while text is being composed before a cell's editor hears
 * it: it is the input method's, whose Escape and Enter choose among its
 * candidates, and an editor would cancel or save its edit by them. It listens in
 * the capture phase, as an editor's own handler runs before `routeKeyDown`.
 */
function keepComposingKeyFromEditor(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.nativeEvent.isComposing && isInCellEditor(event.target)) event.stopPropagation();
}

/**
 * Single keydown handler attached to the grid's outer container. The host's
 * `interceptKey` is asked first, and may take any of these but the last two.
 * Routes events based on which element currently has focus (key-to-action
 * mappings live in `core/requests/key-map.ts`):
 *
 * - Focus on the cursor's cell or row: Alt+Down opens the menu of a cell's column. Any other
 *   key is dispatched to the core. If the
 *   core does not consume Escape, moves focus to the outer container and calls
 *   `preventDefault()` so an enclosing dialog stays open (the event still
 *   bubbles, so host Escape listeners can check `event.defaultPrevented`).
 * - Focus on the outer container: lets Tab leave the grid normally. Dispatches
 *   other keys with `pressedOn: "grid"`; if the grid consumes a movement key,
 *   returns focus to the cursor's element, unless the pager took it. Unbound keys
 *   pass through to the page.
 * - Focus on a level's Retry button: Enter and Space move focus to the outer
 *   container and dispatch `"refetchWhenShown"`.
 * - Focus in the editor open in the cursor's cell: dispatches the key with
 *   `pressedOn: "editor"`. The core uses Tab alone. Focus stays in the editor when
 *   that is refused because its text cannot be parsed. A key by which the editor
 *   itself ended the edit is kept from the browser.
 * - Focus on anything else (for example, an interactive control rendered by the
 *   host inside a cell): ignores the event so that control handles its own keys.
 */
function routeKeyDown(
  runtime: ReactGridRuntime,
  cursorFocus: CursorFocus,
  rowViewport: RowViewport | null,
  interceptKey: KeyInterceptor | undefined,
  setColumnMenu: SetColumnMenu | undefined,
  event: KeyboardEvent<HTMLDivElement>,
): void {
  if (event.nativeEvent.isComposing) return;
  const box = event.currentTarget;
  const target = keyTargetOf(event.target, box, cursorFocus.element);
  if (target.kind === "none") return;
  if (target.kind === "editor") {
    sendKey(runtime, cursorFocus, rowViewport, event, "editor");
    // The key ended the edit, as Enter does, and focus may be on a button by now, such
    // as the pager's Next. The browser would press that button with the same key.
    if (openEditIdOf(runtime) === undefined) event.preventDefault();
    return;
  }
  if (interceptKey && isTakenByHost(runtime, interceptKey, event, target.kind)) {
    event.preventDefault();
    return;
  }
  switch (target.kind) {
    case "cursor": {
      if (isColumnMenuKey(event) && openMenuOfCursorColumn(runtime, cursorFocus, setColumnMenu)) {
        event.preventDefault();
        return;
      }
      const isConsumed = sendKey(runtime, cursorFocus, rowViewport, event, "cursor");
      if (!isConsumed && event.key === "Escape") {
        event.preventDefault();
        box.focus({ preventScroll: true });
      }
      return;
    }
    case "box": {
      if (event.key === "Tab") return;
      const isConsumed = sendKey(runtime, cursorFocus, rowViewport, event, "grid");
      // If a movement key is consumed without moving the cursor (for example,
      // Page Down on the last row), the core emits no focus notice, so restore
      // focus to the cursor element here. When the key led to the pager, focus is
      // on the pager's button by now and stays there.
      if (isConsumed && box.ownerDocument.activeElement === box) returnFocusToCursor(cursorFocus, box, rowViewport);
      return;
    }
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

/** Alt+Down, which the core's key map leaves free. It is here because the menu is the renderer's. */
function isColumnMenuKey({ key, altKey, shiftKey, ctrlKey, metaKey }: KeyboardEvent): boolean {
  return key === "ArrowDown" && altKey && !shiftKey && !ctrlKey && !metaKey;
}

/** Asks the host's `interceptKey` about the key of `event`, pressed on `target`. A host that throws has not taken it. */
function isTakenByHost(
  runtime: ReactGridRuntime,
  interceptKey: KeyInterceptor,
  event: KeyboardEvent<HTMLDivElement>,
  target: Exclude<KeyTarget["kind"], "editor" | "none">,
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

/** Which way the key moves the cursor by a page, with Shift as the end of a range, or null when it does not. The key map binds neither key with another modifier. */
function pageDirectionOf({ key, hasControl, hasAlt, hasMeta }: PressedKey): PageDirection | null {
  if (hasControl || hasAlt || hasMeta) return null;
  return key === "PageDown" ? "down" : key === "PageUp" ? "up" : null;
}

/**
 * Dispatches a `"pressKey"` command for `event` and returns whether the grid
 * consumed it. Calls `preventDefault()` if it did, and also if the key was refused
 * because the open editor holds text that cannot be parsed. A character that opened
 * an editor whose input takes it from the browser is not prevented: React mounts and
 * focuses the editor before the browser types the character.
 */
function sendKey(
  runtime: ReactGridRuntime,
  cursorFocus: CursorFocus,
  rowViewport: RowViewport | null,
  event: KeyboardEvent<HTMLDivElement>,
  pressedOn: KeyCommand["pressedOn"],
): boolean {
  const pressedKey = pressedKeyOf(event);
  // No key pages in an editor. For any other key nothing is measured or mounted.
  const pageDirection = pressedOn === "editor" ? null : pageDirectionOf(pressedKey);
  const pageRowCount = pageDirection ? pageRowCountAt(cursorFocus.element, pageDirection, rowViewport) : 1;
  const reply = runtime.dispatch({ do: "pressKey", ...pressedKey, pressedOn, pageRowCount });
  const isConsumed = reply.ok && reply.isConsumed === true;
  const isLeftToBrowser = pressedOn === "cursor" && isOpeningKeyOfBrowserInput(runtime);
  if ((isConsumed && !isLeftToBrowser) || isEditUnparsed(reply)) event.preventDefault();
  if (isEditUnparsed(reply)) focusCellEditor(cursorFocus);
  return isConsumed;
}

/** Whether the key just pressed on the cursor's cell typed a character that opened an editor whose column leaves it to the browser. */
function isOpeningKeyOfBrowserInput(runtime: ReactGridRuntime): boolean {
  const cursor = runtime.read(topics.cursor());
  if (cursor.at !== "cell") return false;
  if (runtime.read(topics.cell(cursor.rowId, cursor.colId))?.edit?.start.kind !== "type") return false;
  const { columns } = runtime.schema.levels[LevelPath.levelName(RowId.levelPath(cursor.rowId))];
  return columns.find(({ id }) => id === cursor.colId)?.edit?.isOpeningKeyLeftToBrowser ?? false;
}

/**
 * Whether a copy or a paste is for the grid: the cursor's element has keyboard
 * focus, and not an open editor or a control in a cell, whose text the browser
 * copies and pastes. Focus is asked and not the event's target, which for a copy is
 * where text was last marked.
 */
function isOnCursorCell(cursorFocus: CursorFocus, { currentTarget: box }: ClipboardEvent<HTMLDivElement>): boolean {
  return keyTargetOf(box.ownerDocument.activeElement, box, cursorFocus.element).kind === "cursor";
}

/** Whether the user has marked part of the text in `cell`, which the browser then copies. */
function isTextMarkedIn(cell: Element | null): boolean {
  const marked = cell?.ownerDocument.getSelection();
  return cell !== null && marked != null && !marked.isCollapsed && cell.contains(marked.anchorNode);
}

/** Whether a press or a key was refused because the open editor holds text that cannot be parsed. */
function isEditUnparsed(reply: GridReply): boolean {
  return !reply.ok && reply.refusal.why === "editUnparsed";
}

/**
 * Says that a level is loading its first rows, or that its last fetch failed.
 * While the rows of another query or page are fetched, the style sheet dims the rows
 * that they are to replace. A refresh of the same list shows as `aria-busy` alone. The grid's mouse handler finds the
 * level of the Retry button from the level's box.
 */
function LevelStatusBand({ levelLabel, view }: { readonly levelLabel: string; readonly view: LevelView }) {
  if (view.status === "initialLoading") {
    return (
      <div role="status" data-grid-part="level-status" data-grid-status="loading">
        Loading {levelLabel}…
      </div>
    );
  }
  if (!view.error) return null;
  return (
    <div role="alert" data-grid-part="level-status" data-grid-status="error">
      <span>
        {hasLoaded(view) ? `Couldn't refresh ${levelLabel}` : `Failed to load ${levelLabel}`}: {view.error.message}
      </span>
      <button type="button" data-grid-part="level-status-retry" ref={returnFocusToGridOnRemoval}>
        Retry
      </button>
    </div>
  );
}

/** The row that a host's renderer is given. Only the row's id and the `source` of `view` are in it. */
function levelRowOf(rowId: RowId, view: RowView): LevelRow {
  return view.kind === "draft" ? createDraftLevelRow(rowId, view.source) : createLevelRow(rowId, view.source);
}

/** Whether the rows under a row are listed, or for a row without any, whether its detail levels are shown. Undefined for a row with nothing to expand. */
function isRowExpandedOf(view: RowView): boolean | undefined {
  if (view.canExpandRow) return view.isRowExpanded;
  return view.canExpandDetails ? view.isDetailsExpanded : undefined;
}

const LISTED_FOR_CURSOR_TEXT = "No longer in this list. The row goes when you leave it.";

/**
 * A row and, while it is expanded, its detail levels. Memoized: it re-renders when
 * its own view changes. `aria-level` says how far in the row stands in its own level,
 * from 1 at the top, `aria-posinset` and `aria-setsize` where it stands among the rows
 * beside it under the same row, and `aria-expanded` what its expansion control would
 * close: the rows under it, or else its details. `data-row-status` is how the save of the row as a whole
 * stands, a new row's or a remove's, and the row's tooltip says why one failed.
 * `data-listed-only-for-search-result-descendant` marks a row that did not match the search itself, and is
 * there only because a row under it did. `data-listed-for-cursor` marks a row that the
 * data source's last answer left out, and that goes when the cursor leaves it; the
 * tooltip says so. `rowIndex` is the row's number in its list, from 1, where the list
 * leaves out rows.
 */
const GridRow = memo(function GridRow({
  levelSchema,
  path,
  depth,
  rowId,
  frozenColId,
  rowIndex,
  siblingNumber,
  siblingCount,
  loadingDetailsHeight = 0,
}: RowPlace & {
  readonly levelSchema: LevelSchema;
  readonly path: LevelPath;
  readonly depth: number;
  readonly rowId: RowId;
  readonly frozenColId: ColId | undefined;
}) {
  const runtime = useGridRuntime();
  const cursorFocus = useCursorFocus();
  const view = useTopic(runtime, topics.row(rowId));
  // Made again only for a new source, so a host's renderer that memoizes on the row keeps it while the row is expanded or collapsed.
  const row = useMemo(() => view && levelRowOf(rowId, view), [rowId, view?.source]);
  // The row left the data; its level is about to stop drawing it.
  if (!view || !row) return null;

  const rowSelector = rowSelectorOf(levelSchema);
  const { writeState } = view;
  const goal = view.kind === "draft" ? "saved" : "removed";
  const failure = writeState && writeState.status !== "saving" ? formatFailure(goal, writeState) : undefined;
  const isInTreegrid = hasExpansionControl(levelSchema);
  return (
    <>
      <div
        role="row"
        aria-level={isInTreegrid ? view.depth + 1 : undefined}
        aria-posinset={siblingNumber}
        aria-setsize={siblingCount}
        aria-expanded={isInTreegrid ? isRowExpandedOf(view) : undefined}
        aria-rowindex={rowIndex}
        data-grid-part="row"
        data-row-id={RowId.serialize(rowId)}
        data-row-key={RowId.rowKey(rowId)}
        data-row-kind={row.kind}
        data-row-variant={row.variant}
        data-listed-only-for-search-result-descendant={
          isNodeBackedLevelRow(row) && row.source.isListedOnlyForSearchResultDescendant ? "true" : undefined
        }
        data-row-status={writeState?.status}
        data-listed-for-cursor={view.isListedForCursor ? "true" : undefined}
        title={failure ?? (view.isListedForCursor ? LISTED_FOR_CURSOR_TEXT : undefined)}
        data-expanded={view.isDetailsExpanded ? "true" : undefined}
        data-row-selectable={view.isSelectable ? "true" : undefined}
        data-row-selected={view.isSelected ? "true" : undefined}
        aria-selected={view.isSelected ? true : undefined}
        data-cursor={view.isCursor ? "true" : undefined}
        tabIndex={view.isCursor ? -1 : undefined}
        ref={view.isCursor ? cursorFocus.setCursorElement : undefined}
      >
        {rowSelector ? (
          <RowSelectorCell
            rowSelector={rowSelector}
            row={row}
            isSelectable={view.isSelectable}
            isSelected={view.isSelected}
          />
        ) : null}
        {levelSchema.columns.map((column) => (
          <GridCell
            key={column.id}
            path={path}
            row={row}
            column={column}
            isFrozen={column.id === frozenColId}
            verticalAlign={verticalAlignOf(runtime.schema, levelSchema, column)}
          />
        ))}
      </div>

      {view.detailPaths.map((detailPath) => (
        <NestedGridLevel
          key={LevelPath.serialize(detailPath)}
          path={detailPath}
          depth={depth + 1}
          loadingHeight={loadingDetailsHeight / view.detailPaths.length}
        />
      ))}
    </>
  );
});

/**
 * Renders a single cell. Subscribes to its own cell topic for `value`,
 * `isCursor` and its write, and also re-renders with a new `row` object, which
 * custom cell renderers receive whole. Memoized, so that a row whose number changed
 * because another was added does not draw its cells again. A failed save is said in the
 * cell's tooltip. The open edit's editor is drawn over the cell's content, which
 * stays.
 *
 * A cell that shows only text is one element, as a grid has very many. Its text
 * is in a box of its own only where the cell's element cannot do both jobs: to
 * keep the text at the top while the cell is as tall as the row, and to end it in
 * an ellipsis without cutting off an editor wider than the column. On a card every
 * text has its box, because the style sheet draws the column's name before it.
 *
 * Text must be the only child of the element that holds it. React then sets the
 * element's text. Beside another child, even `null`, React updates and removes a
 * text node it keeps, and throws if a browser's page translation replaced it.
 *
 * Focusable programmatically (`tabIndex={-1}`), but not a tab stop (the
 * outer grid container is the tab stop). In a grid of `interactionMode: "row"` it is not
 * focusable, so that a press on it gives focus to its row. Nor is it in a row that cannot hold
 * the cursor: a press there leaves the cursor, and gives focus to the outer container, where the keys go on.
 */
const GridCell = memo(function GridCell({
  path,
  row,
  column,
  isFrozen,
  verticalAlign,
}: {
  readonly path: LevelPath;
  readonly row: LevelRow;
  readonly column: ColumnSchema;
  readonly isFrozen: boolean;
  readonly verticalAlign: VerticalAlign;
}) {
  const runtime = useGridRuntime();
  const cursorFocus = useCursorFocus();
  const isOnCard = useContext(PresentationContext) === "cards";
  const view = useTopic(runtime, topics.cell(row.id, column.id));
  if (!view) return null;

  const { value, writeState, writeId, edit } = view;
  // A heading, a summary or a static row is no row of the data, so where it has no value there is nothing for the column
  // to draw. A heading's label is not a value of the row, and stands in the column with the expansion control.
  const isBesideTheData = row.kind === "group-header" || row.kind === "summary" || row.kind === "static";
  const hasLabel = row.kind === "group-header" && column.hasExpansionControl === true;
  const hasContent = !isBesideTheData || hasLabel || !isEmptyCellValue(value);
  const content = hasContent ? column.renderCell({ value, writeState, writeId, row, column, path }) : null;
  const text = cellTextOf(content);
  const textAttributes = text && cellTextAttributes(text);
  const hasContentBox = isOnCard || !text || edit !== null || verticalAlign === "top";
  return (
    <div
      role="gridcell"
      data-grid-part="cell"
      data-col-id={column.id}
      data-frozen={isFrozen ? "true" : undefined}
      data-col-name={isOnCard ? column.name : undefined}
      data-card-place={isOnCard ? column.cardPlace : undefined}
      data-align={column.align ?? "left"}
      data-vertical-align={verticalAlign === "top" ? "top" : undefined}
      data-cell-status={writeState?.status ?? "none"}
      aria-invalid={writeState?.status === "refused" ? true : undefined}
      title={writeState && writeState.status !== "saving" ? formatFailure("saved", writeState) : undefined}
      data-cursor={view.isCursor ? "true" : undefined}
      data-in-range={view.isInRange ? "true" : undefined}
      aria-selected={view.isInRange ? true : undefined}
      data-editable={view.isEditable ? "true" : undefined}
      data-editing={edit ? "true" : undefined}
      aria-readonly={view.isEditable ? undefined : true}
      tabIndex={runtime.interactionMode === "row" || !canHoldCursor(row.kind, "cell") ? undefined : -1}
      ref={view.isCursor ? cursorFocus.setCursorElement : undefined}
      {...(hasContentBox ? undefined : textAttributes)}
    >
      {hasContentBox ? (
        <>
          <div data-grid-part="cell-content" {...textAttributes}>
            {text ? text.text : content}
          </div>
          {edit && column.edit ? (
            <CellEditorOverlay
              key={edit.editId}
              editor={column.edit.editor}
              edit={edit}
              value={value}
              row={row}
              column={column}
              path={path}
            />
          ) : null}
        </>
      ) : (
        text.text
      )}
    </div>
  );
});
