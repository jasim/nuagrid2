// Draws the rows of one level, in order. In a grid created with `mountedRows: "all"`
// these are all its rows. In a grid of "reported" they are the rows in view, ten rows'
// height more on each side, and the row that the cursor is on or under. An empty block
// stands for each stretch of rows that is left out, as tall as those rows:
//
//   "above"        orders 0 to 11
//   order 12       the cursor is on it, or on one of its lines
//   "belowCursor"  orders 13 to 30,299
//   orders 30,300 to 30,342
//   "below"        the rest
//
// A list of the root level that is too tall for a browser is drawn shorter than it is, at
// `viewport.listAheadByDue` px less than its offsets (`tall-list.ts`). Every offset here is
// one in the list as it is, and only the blocks make up the difference.
//
// The lines under an order are a list of their own, drawn by the same component. Each
// list has its own heights and range, and none knows the rows of another.
//
// How a list of "reported" comes to be right, before the browser paints:
//
// 1. It is rendered with no rows, and its first layout effect finds what is in view.
// 2. Each time its range changes it reports the range to the core first, so that lines
//    the core has in memory are there when React draws their order.
// 3. After each render it measures its rows. If a height was not as `RowHeights` had
//    it, the list is rendered again with blocks of the right height, and the scroll
//    position moves by as much as the rows in view did (`positionToHold`). If the rows
//    do not reach over the view, more are mounted (`rangeToMount`).
// 4. If its own height changed, the list of the row it is under is rendered again and
//    measures that row.
// 5. After each render it has the lists under its rows look for what is in view. A sort
//    or a collapsed row moves these without rendering them.
//
// A scroll, a change of size, a page key and a key that leads to a far row start at step
// 2 or 3, from `RowViewport`.
//
// A list that is out of view mounts no rows, but it mounts its first row until it has
// measured itself. Its height is a part of the height of the row it is under, and a
// guess there would move the rows in view when the list comes into view.

import {
  memo,
  useCallback,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ListedRows, type RowReference, type RowSequence } from "../core/listed-rows";
import { LevelPath, RowId } from "../core/shared";
import type { MountedRange } from "../core/transition";
import { topics } from "../selectors";
import { useGridRuntime, useTopic, type ReactGridRuntime } from "./grid-runtime";
import { RowHeights, type MeasuredRow } from "./internal/row-heights";
import { positionToHold, rangeToMount, useRowViewport, type PageSpan, type RowViewport } from "./internal/row-viewport";
import { cursorRowAheadByBeside, TALLEST_DRAWN_LIST, type ListHeights } from "./internal/tall-list";

export type LevelRowsProps = {
  readonly path: LevelPath;
  /** That of the level's `LevelView`. */
  readonly areDetailsExpandedByDefault: boolean;
  /** Whether the rows are told where they stand among their siblings. */
  readonly areSiblingsNumbered: boolean;
  /** Draws a row and its details, with `RowId.serialize` of the row as the `key`. Another function draws every row again. */
  readonly renderRow: (rowId: RowId, place: RowPlace) => ReactNode;
};

/** What a row is told of its list. */
export type RowPlace = {
  /** Number of the row in its list, from 1, where that leaves out rows. */
  readonly rowIndex?: number;
  /** Number of the row among its siblings, from 1, and how many they are, where siblings are numbered. */
  readonly siblingNumber?: number;
  readonly siblingCount?: number;
  /** How tall to draw the row's details while they load their first rows. */
  readonly loadingDetailsHeight?: number;
};

/** Apart from `GridLevel`, so that the rows are not gone through when only the level's status changes. */
export const LevelRows = memo(function LevelRows(props: LevelRowsProps) {
  return useGridRuntime().mountedRows === "all" ? <EveryRow {...props} /> : <RowsInView {...props} />;
});

function EveryRow({ path, areSiblingsNumbered, renderRow }: LevelRowsProps) {
  const sequence = useTopic(useGridRuntime(), topics.rowSequence(path));
  const siblingPlaceAt = useSiblingPlaces(sequence, areSiblingsNumbered);
  const references = sequence ? ListedRows.referencesBetween(sequence, 0, ListedRows.count(sequence)) : [];
  return references.map(({ id }, position) => renderRow(id, siblingPlaceAt(position)));
}

/** Gives the place of a row among its siblings by its position, or nothing where they are not numbered. */
function useSiblingPlaces(
  sequence: RowSequence | undefined,
  areSiblingsNumbered: boolean,
): (position: number) => Pick<RowPlace, "siblingNumber" | "siblingCount"> {
  return useMemo(() => {
    if (!sequence || !areSiblingsNumbered) return () => ({});
    const { numbers, counts } = ListedRows.siblingPlaces(sequence);
    return (position: number) => ({ siblingNumber: numbers[position], siblingCount: counts[position] });
  }, [sequence, areSiblingsNumbered]);
}

function RowsInView({ path, areDetailsExpandedByDefault, areSiblingsNumbered, renderRow }: LevelRowsProps) {
  const runtime = useGridRuntime();
  const viewport = useRowViewport();
  const sequence = useTopic(runtime, topics.rowSequence(path));
  const siblingPlaceAt = useSiblingPlaces(sequence, areSiblingsNumbered);
  const cursorRowId = useCursorRowIn(runtime, path);
  const [heights] = useState(() => new RowHeights(areDetailsExpandedByDefault));
  // Beside the range is the runtime it was reported to, because another one has to be told again.
  const [reported, setReported] = useState<{ readonly runtime: ReactGridRuntime; readonly rows: MountedRange }>();
  const [, forceRender] = useReducer((count: number) => count + 1, 0);
  const topBlock = useRef<HTMLDivElement>(null);
  /**
   * The position in `sequence` that `positionToHold` gave at the last scroll, or when the list was first rendered.
   * Once the grid is to scroll to the cursor it is that of the cursor's row. With another sequence, as after a sort, it is chosen again.
   */
  const held = useRef<{ readonly sequence: RowSequence; readonly position: number | null }>(null);

  const mountedRows = reported?.runtime === runtime ? reported.rows : null;
  const stretches = sequence ? stretchesOf(sequence, mountedRows, cursorRowId) : [];
  const isOutermost = LevelPath.parent(path) === null;
  const listAheadBy = isOutermost ? viewport.listAheadByDue : 0;
  const listHeightsOf = (sequence: RowSequence): ListHeights => {
    const listHeight = heights.listHeight(sequence);
    return { listHeight, drawnHeight: isOutermost ? Math.min(listHeight, TALLEST_DRAWN_LIST) : listHeight };
  };
  const cursorRowAheadBy = sequence ? cursorRowAheadByIn(sequence) : 0;

  /** That of the cursor's row, which is `listAheadBy` where it is one of the mounted rows. */
  function cursorRowAheadByIn(sequence: RowSequence): number {
    const cursorRow = stretches.find(({ kind }) => kind === "cursorRow");
    if (!cursorRow) return listAheadBy;
    return cursorRowAheadByBeside(listHeightsOf(sequence), listAheadBy, {
      top: heights.offsetOf(sequence, cursorRow.from),
      bottom: heights.offsetOf(sequence, cursorRow.to),
    });
  }

  useInsertionEffect(() => {
    viewport.countPass();
    if (isOutermost) viewport.recordListAhead(listAheadBy, cursorRowAheadBy);
  });
  useLayoutEffect(() => {
    const block = topBlock.current;
    if (!sequence || !block) return;
    const spanInList = ({ top, bottom }: PageSpan): PageSpan => {
      const listTop = block.getBoundingClientRect().top - listAheadBy;
      return { top: top - listTop, bottom: bottom - listTop };
    };

    const renderAgain = (): void => viewport.requestPass(forceRender);

    const holdRowIn = (view: PageSpan): void => {
      held.current = { sequence, position: positionToHold(heights, sequence, spanInList(view), mountedRows) };
    };

    const holdCursorRow = (): void => {
      const position = cursorRowId === null ? -1 : ListedRows.positionOf(sequence, cursorRowId);
      held.current = { sequence, position: position < 0 ? null : position };
    };

    const mountRowsIn = (view: PageSpan, areRowsMeasured = false): void => {
      const rows = rangeToMount(heights, sequence, spanInList(view), mountedRows, areRowsMeasured);
      if (rows === mountedRows) return;
      viewport.requestPass(() => {
        runtime.dispatch({ do: "setMountedRows", path, rows });
        setReported({ runtime, rows });
      });
    };

    const measureRows = (): void => {
      if (held.current?.sequence !== sequence) holdRowIn(viewport.inView());
      const position = isMasterRowHeld(viewport, path) ? held.current!.position : null;
      const offsetBefore = position === null ? 0 : heights.offsetOf(sequence, position);

      const isExpansionNew = heights.setDetailsExpandedByDefault(areDetailsExpandedByDefault);
      const measured = measureRowsBelow(block, sequence, stretches, (rowId) =>
        areDetailsMeasured(runtime, viewport, rowId),
      );
      const isHeightNew = heights.store(measured);
      if (isExpansionNew || isHeightNew) {
        viewport.scrollAfterRender(position === null ? 0 : heights.offsetOf(sequence, position) - offsetBefore);
        // A held row that turned out so short that it ends above the view is put at its top.
        const { top } = spanInList(viewport.inViewAfterRender());
        if (position !== null && heights.offsetOf(sequence, position + 1) <= top) {
          viewport.scrollAfterRender(heights.offsetOf(sequence, position) - top);
        }
        renderAgain();
      }
      const listHeights = listHeightsOf(sequence);
      if (isOutermost && viewport.correctListAhead(listHeights, spanInList(viewport.inView()))) renderAgain();
      mountRowsIn(viewport.inViewAfterRender(), true);

      viewport.setList(path, {
        body: block.parentElement!,
        ...listHeights,
        isMeasured: ListedRows.count(sequence) === 0 || heights.isMeasured(),
        holdRowIn,
        holdCursorRow,
        isRowHeld: (rowId) =>
          held.current?.position === ListedRows.positionOf(sequence, rowId) && isMasterRowHeld(viewport, path),
        mountRowsIn,
        measureRows,
        renderAgain,
      });
    };

    viewport.scrollToHeldRow();
    measureRows();
    viewport.mountRowsInside(block.parentElement!);
  });
  useLayoutEffect(() => () => viewport.removeList(path), [viewport, path]);

  if (!sequence) return null;
  const aheadOf = ({ kind }: Stretch) => (kind === "cursorRow" ? cursorRowAheadBy : listAheadBy);
  const { listHeight, drawnHeight } = listHeightsOf(sequence);
  // One array of children with keys, so that React keeps the element of the cursor's row, and an
  // editor in it, when the row leaves the mounted range and when it comes back.
  return stretches.flatMap((stretch, index) => {
    const { kind, from, to } = stretch;
    if (isOfRows(stretch)) {
      const loadingDetailsHeight = heights.usualDetailsHeight();
      return referencesIn(sequence, stretch).map(({ id }, index) =>
        renderRow(id, { rowIndex: from + index + 1, loadingDetailsHeight, ...siblingPlaceAt(from + index) }),
      );
    }
    // The block is shorter by as much as the list gets ahead over it.
    const aheadAbove = kind === "above" ? 0 : aheadOf(stretches[index - 1]);
    const aheadBelow = kind === "below" ? listHeight - drawnHeight : aheadOf(stretches[index + 1]);
    const height = heights.offsetOf(sequence, to) - heights.offsetOf(sequence, from) - (aheadBelow - aheadAbove);
    // Rounding can make an empty block come out below 0, and a browser would then keep the height it had.
    const ref = kind === "above" ? topBlock : undefined;
    return (
      <div key={kind} ref={ref} data-grid-part="spacer" aria-hidden="true" style={{ height: Math.max(0, height) }} />
    );
  });
}

/** The row of the level at `path` that the cursor is on or under. The component renders again when that is another row. */
function useCursorRowIn(runtime: ReactGridRuntime, path: LevelPath): RowId | null {
  const subscribe = useCallback((listener: () => void) => runtime.subscribe(topics.cursor(), listener), [runtime]);
  const getCursorRow = () => {
    const cursor = runtime.getSnapshot(topics.cursor());
    let rowId = cursor.at === "none" ? null : cursor.rowId;
    while (rowId !== null && RowId.levelPath(rowId) !== path) rowId = RowId.masterOf(RowId.levelPath(rowId));
    return rowId;
  };
  return useSyncExternalStore(subscribe, getCursorRow, getCursorRow);
}

/**
 * The positions from `from` to `to`, not included, as mounted rows or as the one block that
 * stands for them. `"cursorRow"` is the cursor's row where it is outside the mounted range.
 */
type Stretch = MountedRange & {
  readonly kind: "rows" | "cursorRow" | "above" | "aboveCursor" | "belowCursor" | "below";
};

const isOfRows = ({ kind }: Stretch): boolean => kind === "rows" || kind === "cursorRow";

/** The whole list, from its top. The first stretch is the block "above" and the last is "below", also when they are empty. */
function stretchesOf(
  sequence: RowSequence,
  mountedRows: MountedRange | null,
  cursorRowId: RowId | null,
): readonly Stretch[] {
  const count = ListedRows.count(sequence);
  const from = Math.min(mountedRows?.from ?? 0, count);
  const to = Math.min(mountedRows?.to ?? 0, count);
  const cursor = cursorRowId === null ? -1 : ListedRows.positionOf(sequence, cursorRowId);
  if (cursor >= 0 && cursor < from) {
    return [
      { kind: "above", from: 0, to: cursor },
      { kind: "cursorRow", from: cursor, to: cursor + 1 },
      { kind: "belowCursor", from: cursor + 1, to: from },
      { kind: "rows", from, to },
      { kind: "below", from: to, to: count },
    ];
  }
  if (cursor >= to) {
    return [
      { kind: "above", from: 0, to: from },
      { kind: "rows", from, to },
      { kind: "aboveCursor", from: to, to: cursor },
      { kind: "cursorRow", from: cursor, to: cursor + 1 },
      { kind: "below", from: cursor + 1, to: count },
    ];
  }
  return [
    { kind: "above", from: 0, to: from },
    { kind: "rows", from, to },
    { kind: "below", from: to, to: count },
  ];
}

const referencesIn = (sequence: RowSequence, { from, to }: MountedRange): readonly RowReference[] =>
  ListedRows.referencesBetween(sequence, from, to);

/**
 * Measures the rows of `stretches`, whose elements follow `topBlock` in the same order.
 * A row reaches to the top of the next row or block, so a gap that a host's CSS puts
 * between them counts too. Between a row and that are its details.
 */
function measureRowsBelow(
  topBlock: Element,
  sequence: RowSequence,
  stretches: readonly Stretch[],
  canMeasureDetails: (rowId: RowId) => boolean,
): readonly MeasuredRow[] {
  const measured: MeasuredRow[] = [];
  let element: Element | null = topBlock.nextElementSibling;
  let box = element?.getBoundingClientRect();
  for (const stretch of stretches.slice(1)) {
    const rowIds = isOfRows(stretch) ? referencesIn(sequence, stretch).map(({ id }) => id) : [null];
    for (const rowId of rowIds) {
      if (!element || !box) return measured;
      let next = element.nextElementSibling;
      const hasDetails = isDetailsLevel(next);
      while (isDetailsLevel(next)) next = next!.nextElementSibling;
      const nextBox = next?.getBoundingClientRect();
      if (rowId !== null && nextBox) {
        const detailsHeight = !hasDetails ? 0 : canMeasureDetails(rowId) ? nextBox.top - box.bottom : "loading";
        const rowHeight = hasDetails ? box.height : nextBox.top - box.top;
        const distance = Math.max(Math.abs(box.top), Math.abs(nextBox.top));
        measured.push({ rowId, rowHeight, detailsHeight, distance });
      }
      element = next;
      box = nextBox;
    }
  }
  return measured;
}

const isDetailsLevel = (element: Element | null) => element?.getAttribute("data-grid-part") === "details-level";

/** Whether the levels under the row have their first rows, or an error in their place, and the height that these take is no guess. */
function areDetailsMeasured(runtime: ReactGridRuntime, viewport: RowViewport, rowId: RowId): boolean {
  const detailPaths = runtime.read(topics.row(rowId))?.detailPaths ?? [];
  return detailPaths.every((path) => {
    if (runtime.read(topics.level(path))?.status === "initialLoading") return false;
    return viewport.listAt(path)?.isMeasured !== false;
  });
}

/**
 * Whether the list at `path` may scroll to hold a row still. The top of the view can run
 * through a list of orders and through the lines of one of them. While that order is held,
 * the lines hold a line. While another order is, the list of orders scrolls by all that
 * the order above it grows, and the lines would scroll a second time.
 */
function isMasterRowHeld(viewport: RowViewport, path: LevelPath): boolean {
  const masterRowId = RowId.masterOf(path);
  return masterRowId === null || viewport.listAt(RowId.levelPath(masterRowId))?.isRowHeld(masterRowId) === true;
}
