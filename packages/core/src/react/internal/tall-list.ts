// The places of a list that is drawn shorter than it is. A browser cannot draw an element
// of any height: Chrome puts rows out of line above 16,777,216 px, and Firefox drops the
// height of an element above about 17,900,000 px. So the outermost list of a grid is drawn
// `TALLEST_DRAWN_LIST` px tall at the most. 1,000,000 rows of 33 px in a view of 800 px:
//
//   offset, in the list              0 ... 16,500,000 ... 33,000,000
//   place, in the list as drawn      0 ...  3,000,000 ...  6,000,000
//   listAheadBy, the difference      0 ... 13,500,000 ... 27,000,000
//
// `listAheadBy` stays while the user moves by small distances, so the wheel and the keys
// move the list as far as the scroll box. After a long way it is therefore another than the
// scrollbar's place stands for, and it is set anew by a drag of the scrollbar, by a jump to
// a far row, and near both ends (`listAheadByAfterMove`). A list that is not too tall is 0
// ahead everywhere.
//
// Nothing here reads the DOM. Every function takes the middle of the view as the place or
// the offset, so that the box at half of its way shows the middle of the list.

/** AG Grid allows Firefox as much. 181,000 rows of 33 px. */
export const TALLEST_DRAWN_LIST = 6_000_000;

/** In px. The two are the same for a list that is drawn as tall as it is. */
export type ListHeights = { readonly listHeight: number; readonly drawnHeight: number };

/** A stretch of a list, in px from the top of the list. */
export type ListSpan = { readonly top: number; readonly bottom: number };

/** How far the list is ahead at `place` after a drag of the scrollbar. */
export function listAheadByAtPlace(heights: ListHeights, place: number): number {
  return listAheadByAt(heights, place, heights.drawnHeight);
}

/** How far the list is ahead where `offset` is in view after a jump. `listAheadByAtPlace` is the same at the place that this gives. */
export function listAheadByAtOffset(heights: ListHeights, offset: number): number {
  return listAheadByAt(heights, offset, heights.listHeight);
}

/**
 * How far the list is ahead once the user has moved by a small distance to `offset`, or the
 * heights have changed. It is `listAheadBy` as before, unless the box is near an end. There
 * the list has to be at its own end when the box is, so it is 0 ahead near the start, and
 * the whole difference near the end. The caller moves the box and leaves the list where it
 * is, so the user sees the thumb move and not the rows.
 */
export function listAheadByAfterMove(heights: ListHeights, offset: number, listAheadBy: number): number {
  const { listHeight, drawnHeight } = heights;
  const place = offset - listAheadBy;
  const most = listHeight - drawnHeight;
  const isNearStart = place <= drawnHeight * EXACT_END;
  const isNearEnd = place >= drawnHeight * (1 - EXACT_END);
  const [min, max] = [isNearEnd ? most : 0, isNearStart ? 0 : most];
  return listAheadBy >= min && listAheadBy <= max ? listAheadBy : listAheadByAtOffset(heights, offset);
}

/**
 * How far the cursor's row is ahead of its place when it is outside the `mounted` rows. As
 * far as these, or less or more where it would then be drawn above or below the list. It never
 * comes nearer to them than they are to it in the list, so it does not cover them.
 */
export function cursorRowAheadByBeside(
  { drawnHeight }: ListHeights,
  listAheadBy: number,
  cursorRow: ListSpan,
  mounted: ListSpan,
): number {
  if (cursorRow.bottom <= mounted.top) {
    return Math.max(Math.min(listAheadBy, cursorRow.top), listAheadBy - (mounted.top - cursorRow.bottom));
  }
  return Math.min(Math.max(listAheadBy, cursorRow.bottom - drawnHeight), listAheadBy + cursorRow.top - mounted.bottom);
}

/** The first and the last 100,000 px of a list drawn 6,000,000 px tall. There both ends are reached exactly. */
const EXACT_END = 1 / 60;
/**
 * Between the first and the last 120,000 px the list gets ahead evenly. That these are longer than
 * `EXACT_END` keeps the box from being moved again at once after it was moved near an end.
 */
const EVEN_END = 1 / 50;

/** `distance` is from the top of what is `height` px tall, the list or the list as drawn. */
function listAheadByAt({ listHeight, drawnHeight }: ListHeights, distance: number, height: number): number {
  if (listHeight === drawnHeight) return 0;
  const end = drawnHeight * EVEN_END;
  const share = Math.max(0, Math.min(1, (distance - end) / (height - 2 * end)));
  return share * (listHeight - drawnHeight);
}
