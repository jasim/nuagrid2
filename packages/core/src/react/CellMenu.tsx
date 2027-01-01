// The menu that a right click on a cell opens, and the items a host draws in it.

import { useMemo, type ComponentProps, type ReactNode } from "react";
import { Menu, menuClassNames } from "../column-preset/primitives/menu";
import { LevelPath, type LevelRow } from "../core/shared";
import { copyCells } from "./clipboard";
import { useGridRuntime } from "./grid-runtime";
import type { ColumnSchema } from "./schema";

/** The cell that a menu was opened on, as it was then. */
export type CellMenuContext = {
  readonly path: LevelPath;
  readonly row: LevelRow;
  readonly column: ColumnSchema;
};

/**
 * Draws a host's own items below the grid's. Called when the menu opens. The items are
 * `GridMenuItem` and `GridMenuLinkItem`, with a `GridMenuSeparator` before them.
 */
export type CellMenuItemsRenderer = (context: CellMenuContext) => ReactNode;

/** Where the menu was last opened, and for which cell. Both are kept while it fades out. */
export type CellMenuState = CellMenuContext & {
  readonly isOpen: boolean;
  /** The pointer, from the top left corner of the window. */
  readonly x: number;
  readonly y: number;
};

/**
 * The open menu. Its copies take what Ctrl+C does, the cells of the range or the selected
 * rows: a right click outside them has moved the cursor by now.
 *
 * It is not modal, so a press elsewhere closes it and is a press on what it lands on.
 */
export function CellMenu({
  menu,
  renderItems,
  close,
}: {
  readonly menu: CellMenuState;
  readonly renderItems: CellMenuItemsRenderer | undefined;
  readonly close: () => void;
}) {
  const runtime = useGridRuntime();
  const { isOpen, x, y, path, row, column } = menu;
  const pointer = useMemo(() => ({ getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }), [x, y]);
  return (
    <Menu.Root open={isOpen} onOpenChange={(willBeOpen) => !willBeOpen && close()} modal={false}>
      <Menu.Portal>
        <Menu.Positioner
          className={menuClassNames.positioner}
          anchor={pointer}
          positionMethod="fixed"
          side="bottom"
          align="start"
        >
          <Menu.Popup className={menuClassNames.popup} data-grid-part="cell-menu">
            <GridMenuItem onClick={() => copyCells(runtime, { hasHeaders: false })}>Copy</GridMenuItem>
            <GridMenuItem onClick={() => copyCells(runtime, { hasHeaders: true })}>Copy with headers</GridMenuItem>
            {renderItems?.({ path, row, column })}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** An item of a grid's menu that does something when it is chosen. */
export function GridMenuItem({
  children,
  onClick,
  isDisabled,
}: {
  readonly children: ReactNode;
  readonly onClick: () => void;
  readonly isDisabled?: boolean;
}) {
  return (
    <Menu.Item className={menuClassNames.item} onClick={onClick} disabled={isDisabled}>
      {children}
    </Menu.Item>
  );
}

/**
 * An item of a grid's menu that leads somewhere. It is an `<a>` and takes what an `<a>`
 * takes, so the browser's own ways to open a link work on it.
 */
export function GridMenuLinkItem(props: Omit<ComponentProps<"a">, "className" | "style">) {
  return <Menu.LinkItem className={menuClassNames.linkItem} closeOnClick {...props} />;
}

/** A line between groups of items in a grid's menu. */
export function GridMenuSeparator() {
  return <Menu.Separator className={menuClassNames.separator} />;
}
