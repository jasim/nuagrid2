import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { LevelPath } from "../core/shared";
import { topics } from "../selectors";
import { cn } from "./internal/class-names";
import { formatLevelLabel } from "./internal/labels";
import { useTopic, type ReactGridRuntime } from "./grid-runtime";
import styles from "./level-pager.module.css";

export interface LevelPagerProps {
  readonly runtime: ReactGridRuntime;
  /** The level whose pages it turns. The Down and Up keys of the grid lead only to the pager of the root level. */
  readonly path: LevelPath;
  readonly className?: string;
  readonly style?: CSSProperties;
}

/**
 * Turns the pages of a level: First, Previous, "Page 3 of 12", Next and Last. Last
 * is there only when the data source counts the pages. It draws nothing for a level
 * that is not in pages, or has only one. The buttons count from the page on screen,
 * so a second press before the rows come asks for the same page again.
 *
 * `NuagridRoot` does not draw it: a host mounts it where it wants it, inside the
 * grid's provider or not. It uses only what a host can call, so a host can make its
 * own.
 *
 * Down on the grid's last row focuses Next, and Up on its first row focuses
 * Previous. After a page is turned from there by key, focus goes back to the rows, at
 * the cursor. The arrow key towards the rows goes back without turning the page. A
 * pager that the user came to in another way keeps focus, so that they can press Next
 * several times.
 */
export function LevelPager({ runtime, path, className, style }: LevelPagerProps) {
  const page = useTopic(runtime, topics.level(path))?.page;
  const previousButton = useRef<HTMLButtonElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  // Whether a key in the grid brought focus here, and it has not left since. The focused button itself does
  // not tell: Next is disabled once the last page is in, and the browser then takes focus from it with no blur event.
  const isFocusFromGrid = useRef(false);
  const forgetFocusFromGrid = () => {
    isFocusFromGrid.current = false;
  };

  useEffect(
    () =>
      runtime.onDomNotice(({ path: noticePath, request }) => {
        if (request.kind !== "focusPager" || noticePath !== path) return;
        (request.button === "next" ? nextButton : previousButton).current?.focus();
        isFocusFromGrid.current = true;
      }),
    [runtime, path],
  );

  if (!page || (page.number === 1 && page.isLast)) return null;
  const { number, isLast, pageCount } = page;

  const returnFocusToRows = () => {
    forgetFocusFromGrid();
    const cursor = runtime.read(topics.cursor());
    if (cursor.at !== "none") runtime.dispatch({ do: "moveCursor", to: cursor, focus: "take" });
  };
  const turnTo = async (pageNumber: number) => {
    const reply = await runtime.setPage(path, { number: pageNumber });
    if (reply.ok && reply.outcome === "ready" && isFocusFromGrid.current) returnFocusToRows();
  };
  /** The other arrow is kept from the browser too, so that a held Down does not go on to scroll the page. */
  const returnFocusOn = (arrowToRows: "ArrowUp" | "ArrowDown") => (event: KeyboardEvent) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    if (event.key === arrowToRows) returnFocusToRows();
  };

  return (
    <nav
      className={cn(styles.pager, className)}
      style={style}
      aria-label={`${formatLevelLabel(runtime.schema.levels[LevelPath.levelName(path)])} pages`}
      data-grid-part="pager"
      onBlur={forgetFocusFromGrid}
      onMouseDown={forgetFocusFromGrid}
    >
      <button type="button" disabled={number === 1} onClick={() => turnTo(1)}>
        First
      </button>
      <button
        type="button"
        ref={previousButton}
        disabled={number === 1}
        onClick={() => turnTo(number - 1)}
        onKeyDown={returnFocusOn("ArrowDown")}
      >
        Previous
      </button>
      <span data-grid-part="pager-label">
        {pageCount === undefined ? `Page ${number}` : `Page ${number} of ${pageCount}`}
      </span>
      <button
        type="button"
        ref={nextButton}
        disabled={isLast}
        onClick={() => turnTo(number + 1)}
        onKeyDown={returnFocusOn("ArrowUp")}
      >
        Next
      </button>
      {pageCount === undefined ? null : (
        <button type="button" disabled={isLast} onClick={() => turnTo(pageCount)}>
          Last
        </button>
      )}
    </nav>
  );
}
