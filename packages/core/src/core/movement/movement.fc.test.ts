import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  customersPath,
  generatedDetailsExpandedByDefault,
  generatedSteps,
  generatedStepsOnPages,
  initialSource,
  keyCommand,
  stepOf,
  structure,
} from "../../../testing/customers-and-orders";
import { mountedRows } from "../../../testing/mounted-rows";
import { advanceSession, createSession } from "../../../testing/session";
import { select, topics } from "../../selectors";
import { Cursor, type CursorLocation } from "../cursor";
import { LevelPath, RowId, type ColId } from "../shared";
import { transition, type GridCommand, type GridState } from "../transition";

// Where a key moves the cursor, judged by the rows as the renderer mounts them:
// one plain list (`mountedRows`), in which the rows down are the ones after. Past
// an end of that list Down and Up lead to the pager when the customers have a page there.

type Key = Extract<GridCommand, { do: "pressKey" }>;
type Placed = Exclude<CursorLocation, { at: "none" }>;

const levelNameOf = (rowId: RowId) => LevelPath.levelName(RowId.levelPath(rowId));
const colIdsOf = (rowId: RowId): readonly ColId[] => structure.levels[levelNameOf(rowId)].columns.map(({ id }) => id);

/** Where each key that moves from row to row leads among `rowCount` rows from `rowIndex`. Down and Up go around when no page of customers is there, and the others end at an edge. */
const ROW_KEYS: readonly { readonly key: Key; readonly indexAfter: (rowIndex: number, rowCount: number) => number }[] =
  [
    { key: keyCommand("ArrowDown"), indexAfter: (rowIndex, rowCount) => (rowIndex + 1) % rowCount },
    { key: keyCommand("ArrowUp"), indexAfter: (rowIndex, rowCount) => (rowIndex + rowCount - 1) % rowCount },
    { key: keyCommand("PageDown", {}, 4), indexAfter: (rowIndex, rowCount) => Math.min(rowIndex + 4, rowCount - 1) },
    { key: keyCommand("PageUp", {}, 4), indexAfter: (rowIndex) => Math.max(rowIndex - 4, 0) },
    { key: keyCommand("Home", { hasControl: true }), indexAfter: () => 0 },
    { key: keyCommand("End", { hasControl: true }), indexAfter: (_rowIndex, rowCount) => rowCount - 1 },
  ];

/** Presses `key` and says where the cursor is then. The grid uses every such key. One that leaves the cursor where it was ends the range, and changes nothing when there is none. */
function cursorAfter(state: GridState, key: Key, from: Placed): CursorLocation {
  const made = transition(state, { kind: "command", command: key });
  expect(made.reply).toEqual({ ok: true, isConsumed: true });
  const to = select(made.state, topics.cursor());
  if (JSON.stringify(to) === JSON.stringify(from)) {
    expect(Cursor.rangeStartOf(made.state.cursor)).toBeNull();
    if (Cursor.rangeStartOf(state.cursor) === null) expect(made.state).toBe(state);
  }
  return to;
}

/** The pager's button that `key` leads to from `rowIndex`, if any: Down from the last of `rowCount` rows and Up from the first. */
function pagerButtonFrom(state: GridState, key: Key, rowIndex: number, rowCount: number): "next" | "previous" | null {
  const page = select(state, topics.level(customersPath))!.page;
  if (page === null) return null;
  if (key.key === "ArrowDown" && rowIndex === rowCount - 1 && !page.isLast) return "next";
  if (key.key === "ArrowUp" && rowIndex === 0 && page.number > 1) return "previous";
  return null;
}

/** `lastColIds` holds the column the cursor last stood on in each level, by the level's name. */
function checkEveryMove(state: GridState, from: Placed, lastColIds: ReadonlyMap<string, ColId>): void {
  // Of the kinds a node can be, a static row holds no cursor, and a summary row holds one on a cell only.
  const rows = mountedRows(state).filter(({ kind }) => kind !== "static" && (from.at === "cell" || kind !== "summary"));
  const rowIndex = rows.findIndex(({ id }) => id === from.rowId);
  for (const { key, indexAfter } of ROW_KEYS) {
    const button = pagerButtonFrom(state, key, rowIndex, rows.length);
    if (button !== null) {
      const made = transition(state, { kind: "command", command: key });
      expect(made.notices).toEqual([{ kind: "dom", path: customersPath, request: { kind: "focusPager", button } }]);
      expect(select(made.state, topics.cursor())).toEqual(from);
      continue;
    }
    const rowId = rows[indexAfter(rowIndex, rows.length)].id;
    const colId = lastColIds.get(levelNameOf(rowId)) ?? colIdsOf(rowId)[0];
    expect(cursorAfter(state, key, from), JSON.stringify(key)).toEqual(
      from.at === "row" ? { at: "row", rowId } : { at: "cell", rowId, colId },
    );
  }

  // Tab goes through every cell of the grid, a row after the other, and around; with a cursor on a whole row, through every row.
  const stops: readonly Placed[] =
    from.at === "row"
      ? rows.map(({ id }) => ({ at: "row", rowId: id }))
      : rows.flatMap(({ id }) => colIdsOf(id).map((colId) => ({ at: "cell" as const, rowId: id, colId })));
  const stopIndex = stops.findIndex((stop) => JSON.stringify(stop) === JSON.stringify(from));
  expect(stopIndex).not.toBe(-1);
  expect(cursorAfter(state, keyCommand("Tab"), from)).toEqual(stops[(stopIndex + 1) % stops.length]);
  expect(cursorAfter(state, keyCommand("Tab", { hasShift: true }), from)).toEqual(
    stops[(stopIndex + stops.length - 1) % stops.length],
  );
}

/** Half of the sessions turn the pages of the customers: in `generatedSteps` the customers are almost always a whole list, whose ends lead to no pager. */
const generatedSessions = fc.oneof(generatedSteps, generatedStepsOnPages);

describe("a key that moves the cursor, over generated sessions", () => {
  it("leads to the next row, the previous one, a page on or an edge, in the order the rows are mounted, and Tab to the next cell or whole row", () => {
    fc.assert(
      fc.property(generatedDetailsExpandedByDefault, generatedSessions, (areDetailsExpandedByDefault, steps) => {
        let session = createSession(structure, areDetailsExpandedByDefault, initialSource);
        const lastColIds = new Map<string, ColId>();
        for (const generated of steps) {
          if (generated.do === "answerAgain") continue;
          const before = session.state;
          session = advanceSession(session, stepOf(before, generated));
          if (session.state === before) continue;
          const cursor = select(session.state, topics.cursor());
          if (cursor.at === "none") continue;
          if (cursor.at === "cell") lastColIds.set(levelNameOf(cursor.rowId), cursor.colId);
          // With an editor open a move saves it first, or is refused: that is for the laws of every transition.
          if (Cursor.editOf(session.state.cursor) !== null) continue;
          checkEveryMove(session.state, cursor, lastColIds);
        }
      }),
      { numRuns: 200 },
    );
  });
});
