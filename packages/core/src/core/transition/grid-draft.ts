// Local, step-by-step draft of the next `GridState` during one transition.
//
// Each command or effect-result handler creates a draft from the current state,
// stitches together pure transitions from the domain modules (`open-levels`,
// `listed-rows`, `data-sync`, ...), and calls `finish()` to hand
// `{ state, changes }` to `finalize`. Every step receives the latest slice so later steps can never
// read stale state, and cross-slice invariants (such as initializing or
// cleaning up a level's rows and sync when it opens or closes) live in one
// authoritative place.
//
// The cursor moves here, with what removes or hides its row: `setRows` and
// `setDetailsExpansion` are the only ways rows leave a list or are hidden, and
// each moves the cursor first, from the state as it was before the change.
// Such a move keeps focus where it is and scrolls nothing (`KEEP`).
//
// The domain modules name their transitions by who decided them. Past tense
// records what the data source or the host reported (`rowsFetched`,
// `rowsFetchFailed`), and an imperative is what the grid does
// (`refetch`, `followRows`). `with*` only builds a copy of a
// value with one part different, as a step of either.

import { Cursor, type CursorPosition, type Placement } from "../cursor";
import { DataSync, type SyncTransition } from "../data-sync";
import { ListedRows } from "../listed-rows";
import { OpenLevels, type LevelsChange, type RowQuestions } from "../open-levels";
import { capabilitiesFor, Expansion, LevelPath, RowId, rowKindOf, type ColId, type RowNode, type RowsChange, type SomeRows } from "../shared";
import type { DraftGridState, GridChange } from "./grid-state";

/** The drafted next state (before `effects` are recomputed) and every change recorded along the way. */
export type GridDraftResult = {
  readonly state: DraftGridState;
  readonly changes: readonly GridChange[];
};

export type GridDraft = {
  /** The drafted state so far. */
  current(): DraftGridState;
  /** Whether the level at `path` is open and every row above it expanded, in the drafted state. */
  isShown(path: LevelPath): boolean;
  /**
   * Bring the levels under some rows of a level, or under "all" of them, in
   * step with those rows (`OpenLevels.followRows`), and keep `rowsByLevel` and
   * `sync` in step with the levels that open or close. A level opens with its
   * first fetch out.
   */
  followRows(path: LevelPath, rowIds: SomeRows<RowId>): void;
  /**
   * The one way an input asks for a level's fetch, so that a hidden level
   * never has one out: `fetchNow` when the level is shown, and otherwise the
   * level owes a fetch until it is.
   */
  fetchWhenShown(path: LevelPath, fetchNow: (sync: DataSync) => SyncTransition): void;
  /** Apply a `data-sync` transition for a level. */
  updateSync(path: LevelPath, transitionSync: (sync: DataSync) => SyncTransition): void;
  /**
   * Store updated rows for a level. When the level holds the cursor's row, or
   * a row above it, and `rows` no longer has that row, or it can no longer
   * hold the cursor or have details, the cursor lands first (`Cursor.landingAmong`).
   */
  setRows(path: LevelPath, rows: ListedRows, change: RowsChange): void;
  /**
   * Store the expansion record after rows of the level at `path`, or of every
   * level with null, were expanded or collapsed. When it collapses a row above
   * the cursor, the cursor goes first to the outermost such row.
   */
  setDetailsExpansion(detailsExpansion: Expansion, path: LevelPath | null, rowIds: SomeRows<RowId>): void;
  /** Record a change that did not come from one of the state slices (e.g. a host error). */
  recordChange(change: GridChange): void;
  /** Return the drafted state and recorded changes for `finalize`. */
  finish(): GridDraftResult;
};

/** Start drafting the next grid state from `initial`. */
export function createGridDraft(initial: DraftGridState): GridDraft {
  let state = initial;
  const changes: GridChange[] = [];

  /** Takes one step's next state and what it changed. */
  function take(step: GridDraftResult): void {
    state = step.state;
    changes.push(...step.changes);
  }

  return {
    current() {
      return state;
    },

    isShown(path) {
      return isShownIn(state, path);
    },

    followRows(path, rowIds) {
      take(levelsFollowingRows(state, path, rowIds));
    },

    updateSync(path, transitionSync) {
      take(syncFollowing(state, path, transitionSync));
    },

    fetchWhenShown(path, fetchNow) {
      take(syncFollowing(state, path, isShownIn(state, path) ? fetchNow : (sync) => DataSync.oweFetch(sync, path)));
    },

    setRows(path, rows, change) {
      take(rowsStored(state, path, rows, change));
    },

    setDetailsExpansion(detailsExpansion, path, rowIds) {
      take(expansionStored(state, detailsExpansion, path, rowIds));
    },

    recordChange(change) {
      changes.push(change);
    },

    finish() {
      return { state, changes };
    },
  };
}

/** Whether the level at `path` is open and every row above it expanded in `state`. */
export function isShownIn(state: DraftGridState, path: LevelPath): boolean {
  return OpenLevels.isShown(state.openLevels, path, expansionQuestionsOf(state));
}

/** `state` after a `data-sync` transition for the level at `path`, and what changed. */
function syncFollowing(state: DraftGridState, path: LevelPath, transitionSync: (sync: DataSync) => SyncTransition): GridDraftResult {
  const [sync, syncChanges] = transitionSync(state.sync);
  if (sync === state.sync) return { state, changes: [] };
  return { state: { ...state, sync }, changes: syncChanges.map((change): GridChange => ({ kind: "sync", path, change })) };
}

/** `state` with the levels under some rows of the level at `path`, or under "all" of them, in step with those rows, and what changed. */
function levelsFollowingRows(state: DraftGridState, path: LevelPath, rowIds: SomeRows<RowId>): GridDraftResult {
  const rows = state.rowsByLevel.get(path);
  if (!rows) return { state, changes: [] };
  const [openLevels, levelChanges] = OpenLevels.followRows(state.openLevels, path, rowQuestionsOf(state, path, rows), rowIds);
  if (openLevels === state.openLevels) return { state, changes: [] };
  return {
    state: followOpenedAndClosed({ ...state, openLevels }, levelChanges),
    changes: levelChanges.map((change): GridChange => ({ kind: "levels", path: change.path, change })),
  };
}

/** The expansion record's answer, as the levels ask it. */
function expansionQuestionsOf({ detailsExpansion }: DraftGridState) {
  return { isExpanded: (rowId: RowId) => Expansion.isExpanded(detailsExpansion, rowId) };
}

/** What the levels under the level at `path` ask of its `rows` and of the expansion record. */
function rowQuestionsOf(state: DraftGridState, path: LevelPath, rows: ListedRows): RowQuestions {
  const { isExpanded } = expansionQuestionsOf(state);
  return {
    isExpanded,
    expandedAmong(rowIds) {
      const candidates = rowIds === "all" ? Expansion.candidates(state.detailsExpansion, path, ListedRows.count(rows)) : rowIds;
      return ListedRows.idsAmong(rows, candidates).filter(isExpanded);
    },
    canExpandDetails(rowId) {
      const node = ListedRows.nodeById(rows, rowId);
      return node !== undefined && OpenLevels.canExpandDetails(state.openLevels, path, rowKindOf(node));
    },
  };
}

/**
 * Gives each level that opened its rows and its first fetch, and forgets those
 * of each level that closed, in the order they did: a level that closes and
 * opens again at a path in one input starts afresh.
 */
function followOpenedAndClosed(state: DraftGridState, levelChanges: readonly LevelsChange[]): DraftGridState {
  let { rowsByLevel, sync } = state;
  for (const change of levelChanges) {
    if (change.kind === "opened") {
      rowsByLevel = rowsByLevel.set(change.path, ListedRows.create(change.path));
      // Its "opened" change already names the level to all who follow changes.
      sync = DataSync.open(sync, change.path)[0];
    }
    if (change.kind === "closed") {
      rowsByLevel = rowsByLevel.delete(change.path);
      sync = DataSync.close(sync, change.path);
    }
  }
  return { ...state, rowsByLevel, sync };
}

/** `state` with `rows` stored for the level at `path`, the cursor first moved off a row they drop, and what changed. */
function rowsStored(state: DraftGridState, path: LevelPath, rows: ListedRows, change: RowsChange): GridDraftResult {
  const moved = cursorLeavingRows(state, path, rows);
  return {
    state: { ...moved.state, rowsByLevel: moved.state.rowsByLevel.set(path, rows) },
    changes: [...moved.changes, { kind: "rows", path, change }],
  };
}

/** `state` with the expansion record `detailsExpansion`, the cursor first moved off a row it hides, and what changed. */
function expansionStored(state: DraftGridState, detailsExpansion: Expansion, path: LevelPath | null, rowIds: SomeRows<RowId>): GridDraftResult {
  const moved = cursorLeavingHidden(state, detailsExpansion);
  return {
    state: { ...moved.state, detailsExpansion },
    changes: [...moved.changes, { kind: "detailsExpansion", path, rowIds }],
  };
}

/** How a move made because the cursor's row left or was hidden treats the DOM: it takes no focus from elsewhere and scrolls nothing. */
const KEEP: Placement = { focus: "keep", scroll: "keep" };

/**
 * `state` with the cursor moved off a row that `detailsExpansion` hides: to the
 * outermost row above it that the record collapses, whose level stays shown.
 * Walks up the cursor's path, as many steps as it is deep.
 */
function cursorLeavingHidden(state: DraftGridState, detailsExpansion: Expansion): GridDraftResult {
  const position = Cursor.positionOf(state.cursor);
  if (position.at === "none") return { state, changes: [] };
  let collapsedAbove: RowId | undefined;
  for (let above = LevelPath.parent(RowId.levelPath(position.rowId)); above !== null; above = LevelPath.parent(above.parent)) {
    const rowId = RowId.createForEntity(above.parent, above.parentRowKey);
    if (!Expansion.isExpanded(detailsExpansion, rowId)) collapsedAbove = rowId;
  }
  return collapsedAbove === undefined ? { state, changes: [] } : cursorMovedTo(state, landingOn(state, position, collapsedAbove));
}

/**
 * `state` with the cursor moved off a row that `rows`, coming to the level at
 * `path`, drop: the cursor's own row, gone or no longer able to hold it, or
 * the row of this level above it, gone or no longer able to have details. It
 * lands by `Cursor.landingAmong` over the level's rows as they were. Costs a
 * walk up the cursor's path, and a lookup of each row the landing passes over.
 */
function cursorLeavingRows(state: DraftGridState, path: LevelPath, rows: ListedRows): GridDraftResult {
  const position = Cursor.positionOf(state.cursor);
  if (position.at === "none") return { state, changes: [] };
  const origin = rowOfLevelAtOrAbove(position.rowId, path);
  // The level lists the origin, if the cursor is where it may be: its rows are there.
  const before = state.rowsByLevel.get(path);
  if (origin === undefined || before === undefined) return { state, changes: [] };
  const isOwnRow = origin === position.rowId;
  const canStay = (node: RowNode) =>
    isOwnRow ? holdsCursor(node, position.at) : OpenLevels.canExpandDetails(state.openLevels, path, rowKindOf(node));
  const originNode = ListedRows.nodeById(rows, origin);
  if (originNode !== undefined && canStay(originNode)) return { state, changes: [] };

  const landing = Cursor.landingAmong({
    count: ListedRows.count(before),
    origin: ListedRows.positionOf(before, origin),
    landingAt(at) {
      const [row] = ListedRows.between(before, at, at + 1);
      if (row === undefined) return undefined;
      const node = ListedRows.nodeById(rows, row.id);
      return node !== undefined && holdsCursor(node, position.at) ? row.id : undefined;
    },
  });
  if (landing.to === "row") {
    // In its own list the cursor keeps its column; in a list above, it lands as on a master row.
    if (isOwnRow) return cursorMovedTo(state, position.at === "row" ? { at: "row", rowId: landing.rowId } : { ...position, rowId: landing.rowId });
    return cursorMovedTo(state, landingOn(state, position, landing.rowId));
  }
  const master = LevelPath.parent(path);
  if (master === null) return cursorMovedTo(state, { at: "none" });
  return cursorMovedTo(state, landingOn(state, position, RowId.createForEntity(master.parent, master.parentRowKey)));
}

/** The cursor, now at `position`, put on the row `rowId` of another level: as a cell in that level's landing column, or as the whole row. */
function landingOn(state: DraftGridState, position: Exclude<CursorPosition, { at: "none" }>, rowId: RowId): CursorPosition {
  if (position.at === "row") return { at: "row", rowId };
  const path = RowId.levelPath(rowId);
  const colId: ColId | undefined = Cursor.landingColumn(state.cursor, LevelPath.levelName(path), OpenLevels.columnsOf(state.openLevels, path));
  return colId === undefined ? { at: "none" } : { at: "cell", rowId, colId };
}

/** `state` with the cursor moved to `position`, keeping focus where it is. */
function cursorMovedTo(state: DraftGridState, position: CursorPosition): GridDraftResult {
  const [cursor, changes] = Cursor.moveTo(state.cursor, position, KEEP);
  return { state: { ...state, cursor }, changes: changes.map((change): GridChange => ({ kind: "cursor", path: null, change })) };
}

/** The row `rowId` when the level at `path` lists it, or the row of that level above it, or undefined when the level is not on its path. */
function rowOfLevelAtOrAbove(rowId: RowId, path: LevelPath): RowId | undefined {
  if (RowId.levelPath(rowId) === path) return rowId;
  for (let above = LevelPath.parent(RowId.levelPath(rowId)); above !== null; above = LevelPath.parent(above.parent)) {
    if (above.parent === path) return RowId.createForEntity(path, above.parentRowKey);
  }
  return undefined;
}

/** Whether a row of `node`'s kind can hold the cursor on one of its cells, or on the whole row. */
function holdsCursor(node: RowNode, at: "row" | "cell"): boolean {
  const holds = capabilitiesFor(rowKindOf(node)).cursor;
  return at === "cell" ? holds !== "none" : holds === "cellAndRow";
}
