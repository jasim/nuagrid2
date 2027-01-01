// The menu of a column: how its level is sorted by it, and what a host adds, such as the
// form that filters by it. It opens from the button in the column's header, and by
// Alt+Down on one of its cells.

import { createContext, Fragment, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { columnMenuClassNames, Popover } from "../column-preset/primitives/popover";
import type { LevelPath, SortDescriptor } from "../core/shared";
import { topics } from "../selectors";
import { useGridRuntime } from "./grid-runtime";
import { headerMenuButtonOf } from "./internal/dom-targets";
import type { ColumnSchema } from "./schema";

/** What a host's part of a column's menu is about. */
export type ColumnMenuContext = {
  /** The one open level whose column it is. Its query is what the menu sorts and filters. */
  readonly path: LevelPath;
  readonly column: ColumnSchema;
  /** Closes the menu, as when a filter has been applied. Focus goes back to the cursor. */
  readonly close: () => void;
};

/**
 * Draws a host's own part of a column's menu, below the two sorts. It may hold anything,
 * such as a form. A control with `autoFocus` has the focus when the menu opens.
 */
export type ColumnMenuContentRenderer = (context: ColumnMenuContext) => ReactNode;

/** The menu that was last opened, and what it stands at. Both are kept while it fades out. */
export type ColumnMenuState = Omit<ColumnMenuContext, "close"> & {
  readonly isOpen: boolean;
  /** The button in the column's header, or the cell that Alt+Down was pressed on. */
  readonly anchor: Element;
};

/** Whether the headers of sortable columns have the button that opens the menu. */
export const HeaderMenuButtonContext = createContext(false);

/**
 * The open menu. It is a popover and not a menu of items, whose typeahead would take the
 * letters that are typed in a host's form. A press elsewhere closes it, and is a press on
 * what it lands on. One on a header's button is left to the button, which closes the menu
 * or opens another column's.
 */
export function ColumnMenu({
  menu,
  renderContent,
  close,
  focusAfterClose,
}: {
  readonly menu: ColumnMenuState;
  readonly renderContent: ColumnMenuContentRenderer | undefined;
  readonly close: () => void;
  readonly focusAfterClose: () => HTMLElement | null;
}) {
  const { isOpen, path, column, anchor } = menu;
  return (
    <Popover.Root
      open={isOpen}
      onOpenChange={(willBeOpen, { event }) => {
        if (!willBeOpen && !headerMenuButtonOf(event.target)) close();
      }}
      onOpenChangeComplete={(hasOpened) => {
        // Tab past the last control leaves the focus nowhere.
        if (!hasOpened && document.activeElement === document.body) focusAfterClose()?.focus();
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          className={columnMenuClassNames.positioner}
          anchor={anchor}
          side="bottom"
          align="start"
          sideOffset={4}
        >
          <Popover.Popup
            className={columnMenuClassNames.popup}
            data-grid-part="column-menu"
            finalFocus={focusAfterClose}
          >
            <Popover.Title className={columnMenuClassNames.title}>{column.name}</Popover.Title>
            <SortButton path={path} column={column} direction="ascending" close={close} />
            <SortButton path={path} column={column} direction="descending" close={close} />
            <Fragment key={JSON.stringify([path, column.id])}>{renderContent?.({ path, column, close })}</Fragment>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Sorts the level by this column alone, and closes the menu. */
function SortButton({
  path,
  column,
  direction,
  close,
}: ColumnMenuContext & { readonly direction: SortDescriptor["direction"] }) {
  const runtime = useGridRuntime();
  const sort = () => {
    const level = runtime.read(topics.level(path));
    if (level) void runtime.setQuery(path, { ...level.query, sort: [{ colId: column.id, direction }] });
    close();
  };
  const Arrow = direction === "ascending" ? ArrowUp : ArrowDown;
  return (
    <button type="button" className={columnMenuClassNames.button} onClick={sort}>
      <Arrow aria-hidden="true" size={12} />
      Sort {direction}
    </button>
  );
}
