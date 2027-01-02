import { RowId, type CellCoordinate, type ColId, type LevelPath } from "../../core/shared";

// Grid DOM identity supports two live concerns:
//
//   - CSS reads the stable part names and state attributes for chrome.
//   - Keyboard routing, scroll effects, and cell address parsing read root, row,
//     and cell identity from the same rendered elements.
//
// A concrete cell is the element with both `data-grid-part="cell"` and the
// matching column id. A header also has `data-col-id`, so cell lookup must
// include the cell part marker.
const GRID_ROOT_SELECTOR = "[data-grid-path]";
const GRID_ROW_SELECTOR = '[data-grid-part="row"]';
const GRID_CELL_SELECTOR = '[data-grid-part="cell"]';

export function gridRootIdentityAttributes(path: LevelPath): {
  "data-grid-part": "root";
  "data-grid-path": LevelPath;
} {
  return {
    "data-grid-part": "root",
    "data-grid-path": path,
  };
}

// The id is set through the DOM, which keeps it as it is. As HTML markup it
// would not survive: the HTML parser replaces NUL and turns CR into LF.
export function gridRowIdentityAttributes(rowId: RowId): {
  "data-grid-part": "row";
  "data-row-id": RowId;
} {
  return {
    "data-grid-part": "row",
    "data-row-id": rowId,
  };
}

export function gridCellIdentityAttributes(colId: ColId): {
  "data-grid-part": "cell";
  "data-col-id": ColId;
} {
  return {
    "data-grid-part": "cell",
    "data-col-id": colId,
  };
}

export function isEventInGridRoot(target: EventTarget | null, root: HTMLElement): boolean {
  // Native keydown events bubble through nested grids. The closest grid root
  // around the event target is the active keyboard scope for that event; every
  // ancestor grid sees the bubble and exits here.
  return elementFromEventTarget(target)?.closest(GRID_ROOT_SELECTOR) === root;
}

// A cell can open a dialog rendered elsewhere in the document; React still
// sends the dialog's events through the cell, row and grid that opened it.
// Only a target inside `currentTarget`'s own DOM subtree belongs to it.
export function isEventTargetWithin(target: EventTarget | null, currentTarget: Node): boolean {
  return typeof Node !== "undefined" && target instanceof Node && currentTarget.contains(target);
}

// A control inside a row or cell that handles its own pointer input (a
// cell action, a cell editor) marks itself with these attributes. A
// press on it is then not a press on its cell: `pressTargetOf` decides this
// for the grid's one mouse handler, so a control does not need to know which
// events the grid listens to. A control a cell renderer draws without the mark
// moves the cursor as well.
export function ownPointerInputAttributes(): { "data-grid-own-pointer": "" } {
  return { "data-grid-own-pointer": "" };
}

const OWN_POINTER_SELECTOR = "[data-grid-own-pointer]";

// Whether a pointer event reaching a row or cell shell (`currentTarget`) is
// that shell's gesture: its target is within the shell
// (`isEventTargetWithin`) and not inside a marked control in the shell. A
// marked element around the whole grid (outside `currentTarget`) does not
// count.
export function isShellGestureEvent(target: EventTarget | null, currentTarget: Node): boolean {
  if (!isEventTargetWithin(target, currentTarget)) return false;
  const control = elementFromEventTarget(target)?.closest(OWN_POINTER_SELECTOR);
  return !control || !currentTarget.contains(control);
}

/**
 * The mark of a list that belongs to a cell editor and is drawn outside its
 * cell, as a combobox draws its options in a portal. Focus that goes into it has
 * not left the editor, so the edit stays open. A host's own editor with such a
 * list spreads this onto the list's outermost element.
 */
export function editorListAttributes(): { "data-grid-editor-list": "" } {
  return { "data-grid-editor-list": "" };
}

const EDITOR_SELECTOR = '[data-grid-part="editor-overlay"]';
const EDITOR_OR_LIST_SELECTOR = `${EDITOR_SELECTOR}, [data-grid-editor-list]`;

/** Whether `target` is in an open cell editor, or in a list marked as an editor's own. */
export function isInCellEditor(target: EventTarget | null): boolean {
  return elementFromEventTarget(target)?.closest(EDITOR_OR_LIST_SELECTOR) != null;
}

/** The box of the editor open in `cell`, if one is drawn. */
export function findCellEditorElement(cell: Element): HTMLElement | null {
  return cell.querySelector<HTMLElement>(EDITOR_SELECTOR);
}

const EXPAND_CHEVRON_SELECTOR = '[data-grid-part="expand-chevron"]';
const LEVEL_STATUS_RETRY_SELECTOR = '[data-grid-part="level-status-retry"]';
const ROW_HEADER_CONTROL_SELECTOR = '[data-grid-part="row-header-control"]';
const HEADER_MENU_BUTTON_SELECTOR = '[data-grid-part="header-menu-button"]';
const COLUMN_RESIZE_HANDLE_SELECTOR = '[data-grid-part="column-resize-handle"]';
const HEADER_CELL_SELECTOR = '[data-grid-part="header-cell"]';
const SORTABLE_HEADER_SELECTOR = '[data-grid-part="header-cell"][data-sortable="true"]';

/**
 * What a press inside the grid's outermost box lands on: a row's expand
 * chevron, a level's Retry button, the control at the start of a row or of a level's header, the edge of a column in its header, the header of a column that can be sorted by,
 * the button in it that opens the column's menu, or a cell. None for a target outside `root`'s own DOM subtree (a dialog a cell
 * opened elsewhere), inside a control marked with `ownPointerInputAttributes`, or
 * on none of these (any other header, the space between levels).
 */
export type PressTarget =
  | { readonly kind: "expandChevron"; readonly rowId: RowId }
  | { readonly kind: "levelStatusRetry"; readonly path: LevelPath }
  | { readonly kind: "rowSelector"; readonly rowId: RowId }
  | { readonly kind: "levelSelector"; readonly path: LevelPath }
  | { readonly kind: "columnEdge"; readonly path: LevelPath; readonly colId: ColId }
  | { readonly kind: "sortableHeader"; readonly path: LevelPath; readonly colId: ColId }
  | { readonly kind: "headerMenuButton"; readonly path: LevelPath; readonly colId: ColId }
  | { readonly kind: "cell"; readonly coordinate: CellCoordinate }
  | { readonly kind: "none" };

const NO_PRESS_TARGET: PressTarget = { kind: "none" };

// The grid listens to the pointer once, on its outermost box, so no cell, row
// or level holds a handler of its own; the grid's own controls are told apart
// here by their part name. A chevron and a Retry button sit inside a cell or a
// level, so they are looked for before the cell. The control at the start of a header is in no row.
export function pressTargetOf(target: EventTarget | null, root: Node): PressTarget {
  if (!isEventTargetWithin(target, root)) return NO_PRESS_TARGET;
  const element = elementFromEventTarget(target);
  const chevron = element?.closest(EXPAND_CHEVRON_SELECTOR);
  if (chevron) {
    const rowId = chevron.closest(GRID_ROW_SELECTOR)?.getAttribute("data-row-id");
    return rowId ? { kind: "expandChevron", rowId: rowId as unknown as RowId } : NO_PRESS_TARGET;
  }
  const retry = element?.closest(LEVEL_STATUS_RETRY_SELECTOR);
  if (retry) {
    const path = retry.closest(GRID_ROOT_SELECTOR)?.getAttribute("data-grid-path");
    return path ? { kind: "levelStatusRetry", path: path as unknown as LevelPath } : NO_PRESS_TARGET;
  }
  const selector = element?.closest(ROW_HEADER_CONTROL_SELECTOR);
  if (selector) {
    const rowId = selector.closest(GRID_ROW_SELECTOR)?.getAttribute("data-row-id");
    if (rowId) return { kind: "rowSelector", rowId: rowId as unknown as RowId };
    const path = selector.closest(GRID_ROOT_SELECTOR)?.getAttribute("data-grid-path");
    return path ? { kind: "levelSelector", path: path as unknown as LevelPath } : NO_PRESS_TARGET;
  }
  const control = element?.closest(OWN_POINTER_SELECTOR);
  if (control && root.contains(control)) return NO_PRESS_TARGET;
  const isOnEdge = element?.closest(COLUMN_RESIZE_HANDLE_SELECTOR) != null;
  const header = element?.closest(isOnEdge ? HEADER_CELL_SELECTOR : SORTABLE_HEADER_SELECTOR);
  if (header) {
    const path = header.closest(GRID_ROOT_SELECTOR)?.getAttribute("data-grid-path");
    const colId = header.getAttribute("data-col-id");
    const kind = isOnEdge ? "columnEdge" : headerMenuButtonOf(target) ? "headerMenuButton" : "sortableHeader";
    return path && colId ? { kind, path: path as unknown as LevelPath, colId } : NO_PRESS_TARGET;
  }
  const coordinate = cellCoordinateFromEventTarget(target);
  return coordinate ? { kind: "cell", coordinate } : NO_PRESS_TARGET;
}

/** The header that the edge `target` belongs to. */
export function headerCellOf(target: EventTarget | null): Element | null {
  return elementFromEventTarget(target)?.closest(HEADER_CELL_SELECTOR) ?? null;
}

/** The boxes of the open levels named `levelName` in the grid `box`. */
export function levelBoxesOf(box: HTMLElement, levelName: string): readonly HTMLElement[] {
  return [box, ...box.querySelectorAll<HTMLElement>(GRID_ROOT_SELECTOR)].filter(
    (levelBox) => levelBox.getAttribute("data-grid-level") === levelName,
  );
}

/**
 * The header of a column, and its cells that are mounted, in one level and not in the levels
 * under its rows. A group's heading is left out, because its label reads on over the cells after it.
 */
export function columnElementsOf(levelBox: HTMLElement, colId: ColId): readonly Element[] {
  const inColumn = `[data-col-id="${cssStringEscape(colId)}"]`;
  return [...levelBox.querySelectorAll(`:scope > * > :not([data-row-kind="group-header"]) > ${inColumn}`)];
}

/** The button that `target` is in, if it is one that opens a column's menu from the header. */
export function headerMenuButtonOf(target: EventTarget | null): Element | null {
  return elementFromEventTarget(target)?.closest(HEADER_MENU_BUTTON_SELECTOR) ?? null;
}

const LINK_OR_CONTROL_SELECTOR = "a, button, input, select, textarea";

/** Whether `target` is in a link, a button or a form control, which does its own work when it is pressed. */
export function isInLinkOrControl(target: EventTarget | null): boolean {
  return elementFromEventTarget(target)?.closest(LINK_OR_CONTROL_SELECTOR) != null;
}

/**
 * Identifies which grid target currently has keyboard focus when a keydown
 * event reaches the outer container `box`: the cursor's cell or row
 * (`cursorElement`), the cell editor open in it, the outer container itself, or
 * a level's Retry button.
 * Returns `{ kind: "none" }` for anything else (such as a host-rendered control
 * inside a cell), so that control handles its own keys.
 */
export type KeyTarget =
  | { readonly kind: "cursor" }
  | { readonly kind: "editor" }
  | { readonly kind: "box" }
  | { readonly kind: "levelStatusRetry"; readonly path: LevelPath }
  | { readonly kind: "none" };

const NO_KEY_TARGET: KeyTarget = { kind: "none" };

export function keyTargetOf(target: EventTarget | null, box: Element, cursorElement: Element | null): KeyTarget {
  if (target === box) return { kind: "box" };
  if (target !== null && target === cursorElement) return { kind: "cursor" };
  if (isInCellEditor(target)) return { kind: "editor" };
  const pressed = pressTargetOf(target, box);
  return pressed.kind === "levelStatusRetry" ? pressed : NO_KEY_TARGET;
}

/** The height of the root level's header, which stays at the top of the view and covers rows there. `box` is the grid's outermost box. */
export function rootHeaderHeightOf(box: Element): number {
  // The first header inside `box` stands before those of any detail levels.
  return box.querySelector('[data-grid-part="header"]')?.getBoundingClientRect().height ?? 0;
}

export function findGridRowElement(container: ParentNode, rowId: RowId): HTMLElement | null {
  // A row key may hold NUL or a lone surrogate, which CSS replaces before it
  // matches a selector, so the attribute is compared as it is.
  const serialized = RowId.serialize(rowId);
  const rows = container.querySelectorAll<HTMLElement>(GRID_ROW_SELECTOR);
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].getAttribute("data-row-id") === serialized) return rows[i];
  }
  return null;
}

export function findGridCellElement(container: ParentNode, coordinate: CellCoordinate): HTMLElement | null {
  // Cell effects are path-local because the caller already holds the grid root.
  // Row lookup runs first so the column selector cannot match another row.
  return (
    findGridRowElement(container, coordinate.rowId)?.querySelector<HTMLElement>(gridCellSelector(coordinate.colId)) ??
    null
  );
}

/** The cell that `target` is in. An event handler reads the cell with this, because `findGridCellElement` goes through every mounted row. */
export function cellElementOf(target: EventTarget | null): Element | null {
  return elementFromEventTarget(target)?.closest(GRID_CELL_SELECTOR) ?? null;
}

export function cellCoordinateFromEventTarget(target: EventTarget | null): CellCoordinate | null {
  // A pointer or clipboard event can start inside renderer output. Walking up
  // to the cell and its row finds the cell without reading array indexes or
  // rendered order. The row id holds the level's path.
  const cell = cellElementOf(target);
  if (!cell) return null;

  const rowId = cell.closest<HTMLElement>(GRID_ROW_SELECTOR)?.getAttribute("data-row-id");
  const colId = cell.getAttribute("data-col-id");
  if (!rowId || !colId) return null;
  return { rowId: rowId as unknown as RowId, colId };
}

// Returns true if `target` is a cell element belonging directly to the grid `box`
// (false for controls inside a cell or cells belonging to a nested independent grid).
export function isCellOfGrid(target: EventTarget | null, box: Element): boolean {
  const element = elementFromEventTarget(target);
  return element !== null && element.matches(GRID_CELL_SELECTOR) && outermostBoxOf(element) === box;
}

// The grid's outermost box around `element`: its root level's box.
export function outermostBoxOf(element: Element): HTMLElement | null {
  return element.closest<HTMLElement>(OUTERMOST_BOX_SELECTOR);
}

const OUTERMOST_BOX_SELECTOR = '[data-grid-path][data-grid-depth="0"]';

// Whether `element` is the cell at `(rowId, colId)`, or the row `rowId` itself when `colId` is null.
export function isElementAt(element: Element, rowId: RowId, colId: ColId | null): boolean {
  const row = colId === null ? element : element.closest(GRID_ROW_SELECTOR);
  const isPart =
    colId === null
      ? element.matches(GRID_ROW_SELECTOR)
      : element.matches(GRID_CELL_SELECTOR) && element.getAttribute("data-col-id") === colId;
  return isPart && row?.getAttribute("data-row-id") === RowId.serialize(rowId);
}

function gridCellSelector(colId: ColId): string {
  return `${GRID_CELL_SELECTOR}[data-col-id="${cssStringEscape(colId)}"]`;
}

function elementFromEventTarget(target: EventTarget | null): Element | null {
  // Some native events target text nodes. `closest` exists only on Element, and
  // text nodes use their parent element as the rendered interaction target.
  if (typeof Element !== "undefined" && target instanceof Element) {
    return target;
  }
  if (typeof Node !== "undefined" && target instanceof Node) {
    return target.parentElement;
  }
  return null;
}

function cssStringEscape(value: string): string {
  // Column ids may contain `.`, `#`, quotes, backslashes, or control
  // characters. Attribute selectors place those values inside a quoted CSS
  // string, so escaping follows CSS string rules rather than identifier rules.
  // The space after a hex escape terminates it before the next literal
  // character in the selector.
  return value.replace(/["\\\n\r\f]/g, (character) => {
    switch (character) {
      case '"':
        return "\\22 ";
      case "\\":
        return "\\5c ";
      case "\n":
        return "\\a ";
      case "\r":
        return "\\d ";
      case "\f":
        return "\\c ";
      default:
        return character;
    }
  });
}
