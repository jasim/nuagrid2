// The levels that are open, the rows in them, and what is being loaded.
//
// A level exists only while it is on show: the root, and the levels under each
// expanded row. It opens without rows and with a fetch out for them. When its
// row collapses or leaves the data it goes, with its rows and its fetch, and
// so do the levels below it.

import {
  canExpandDetails,
  scopes,
  topics,
  type DetailLevel,
  type LevelId,
  type LevelLoad,
  type SelectableLevel,
  type SelectableState,
  type Stamp,
  type TopicScope,
} from "../../selectors";
import {
  childPath,
  displayedRowById,
  isDetailsExpanded,
  makeEntityRowId,
  pathLevelName,
  pathParent,
  rowKey,
  type ColId,
  type DisplayedRows,
  type DisplayedRowSequence,
  type GridPath,
  type LevelRow,
  type PMap,
  type RowId,
} from "../shared";
import { fetchOf, withEffectsOfLevel, type GridEffects } from "./effects";
import { readRows } from "./read-rows";

/** The part of a grid schema the core reads: which levels exist, and how they nest. */
export type GridStructure = {
  readonly rootLevel: string;
  readonly levels: Readonly<
    Record<
      string,
      {
        readonly columns: readonly { readonly id: ColId }[];
        readonly childLevels: readonly string[];
      }
    >
  >;
};

export type GridLevel = SelectableLevel & {
  /** Where the level is in the data. Fixed for its life. */
  readonly path: GridPath;
};

/** What the open levels are made from, and the levels themselves. */
export type LevelsState = Pick<SelectableState, "levelsRevision" | "detailsExpansion"> & {
  readonly levels: PMap<LevelId, GridLevel>;
  /** Fixed for the life of the grid. */
  readonly structure: GridStructure;
  /** The id of the next level to open. An id is never used again, so it names one opening of one level. */
  readonly nextLevelId: LevelId;
  readonly nextStamp: Stamp;
  /** The outside work that should be running. Derived from `levels`, and kept in step with each change to them. */
  readonly effects: GridEffects;
};

/** A change to the open levels, with the topics it may have changed. */
export type LevelsEdit = {
  readonly levels: Pick<LevelsState, "levels" | "levelsRevision" | "nextLevelId" | "nextStamp" | "effects">;
  readonly topics: readonly TopicScope[];
};

const NO_ROWS: DisplayedRows = { rows: [], rowIndexById: new Map() };
const NO_SEQUENCE: DisplayedRowSequence = { rows: [] };

/** Opens the level at `path`. Its id is the `nextLevelId` of `state`. */
export function withLevelOpen(state: LevelsState, path: GridPath): LevelsEdit {
  const editor = levelsEditor(state);
  editor.open(path);
  return editor.finish();
}

/** Opens the levels under a row. */
export function withDetailsOpen(state: LevelsState, level: LevelId, row: RowId): LevelsEdit {
  const editor = levelsEditor(state);
  editor.openUnder(level, row);
  return editor.finish();
}

/** Closes the levels under a row, and those open below them. */
export function withDetailsClosed(state: LevelsState, level: LevelId, row: RowId): LevelsEdit {
  const editor = levelsEditor(state);
  editor.closeUnder(level, row);
  return editor.finish();
}

/** Fetches a level's rows, in place of any fetch that is out for it. It keeps the rows it has until then. */
export function withRefetch(state: LevelsState, level: LevelId): LevelsEdit {
  const editor = levelsEditor(state);
  editor.refetch(level);
  return editor.finish();
}

/** Ends a level's fetch with the rows it brought; or with an error, if the grid cannot show them. */
export function withFetchedRows(state: LevelsState, level: LevelId, nodes: unknown): LevelsEdit {
  const editor = levelsEditor(state);
  editor.fill(level, nodes);
  return editor.finish();
}

/** Ends a level's fetch with an error. It keeps the rows it has. */
export function withFetchFailed(state: LevelsState, level: LevelId, error: Error): LevelsEdit {
  const editor = levelsEditor(state);
  editor.fail(level, error);
  return editor.finish();
}

/** The open level at `path`, found by going down from the root, or undefined when none is open there. */
export function levelAtPath(
  state: Pick<SelectableState, "rootLevel"> & Pick<LevelsState, "levels">,
  path: GridPath,
): LevelId | undefined {
  const above = pathParent(path);
  if (above === null) return state.levels.get(state.rootLevel)?.path === path ? state.rootLevel : undefined;
  const parent = levelAtPath(state, above.parent);
  if (parent === undefined) return undefined;
  // Only an entity has levels under it, whichever kind of entity it is.
  const details = state.levels.get(parent)?.detailsByRow.get(makeEntityRowId(above.parent, above.parentRowKey));
  return details?.find((detail) => detail.path === path)?.id;
}

/**
 * Works on the next version of the levels, and notes what changes as it goes.
 * What a level already had is kept as the same objects wherever it still
 * holds, and a view that gets the same objects wakes nobody: the row of a
 * `TreeNode` that is the same object, the levels under a row that stays, and
 * the order of a level's rows.
 */
function levelsEditor({ structure, detailsExpansion, levelsRevision, ...state }: LevelsState) {
  let { levels, nextLevelId, nextStamp, effects } = state;
  const changed: TopicScope[] = [];
  let hasOpenedOrClosed = false;

  /** Puts a level in place of the one with its id. The only way a level changes, so `effects` follows it here. */
  function put(id: LevelId, next: GridLevel | undefined): void {
    effects = withEffectsOfLevel(effects, id, levels.get(id), next);
    levels = next ? levels.set(id, next) : levels.delete(id);
  }

  function setLoad(id: LevelId, level: GridLevel, load: LevelLoad): void {
    put(id, { ...level, load });
    changed.push(topics.level(id));
  }

  function open(path: GridPath): DetailLevel {
    const id = nextLevelId++;
    const { columns, childLevels } = structure.levels[pathLevelName(path)] ?? { columns: [], childLevels: [] };
    put(id, {
      path,
      load: { status: "initialLoading", fetch: nextStamp++ },
      abilities: null,
      query: null,
      shownSort: undefined,
      totalCount: undefined,
      updating: false,
      epoch: 0,
      displayed: NO_ROWS,
      sequence: NO_SEQUENCE,
      colIndexById: new Map(columns.map((column, index) => [column.id, index])),
      rowSelection: new Set(),
      cellRange: null,
      childLevels,
      detailsByRow: new Map(),
    });
    hasOpenedOrClosed = true;
    return { id, path };
  }

  function openDetails({ path, childLevels }: GridLevel, row: RowId): readonly DetailLevel[] {
    return childLevels.map((name) => open(childPath(path, rowKey(row), name)));
  }

  function close(details: readonly DetailLevel[]): void {
    for (const { id } of details) {
      const level = levels.get(id);
      if (!level) continue;
      put(id, undefined);
      changed.push(scopes.levelAll(id));
      hasOpenedOrClosed = true;
      level.detailsByRow.forEach(close);
    }
  }

  function fail(id: LevelId, error: Error): void {
    const level = levels.get(id);
    if (!level) return;
    setLoad(id, level, { status: level.load.status === "initialLoading" ? "initialError" : "refreshError", error });
  }

  return {
    open,
    fail,

    refetch(id: LevelId): void {
      const level = levels.get(id);
      if (!level) return;
      const hasLoaded = level.load.status !== "initialLoading" && level.load.status !== "initialError";
      setLoad(id, level, { status: hasLoaded ? "refreshing" : "initialLoading", fetch: nextStamp++ });
    },

    /** Puts `nodes` in a level, opens the levels under new rows that are expanded, and closes those of rows that went. */
    fill(id: LevelId, nodes: unknown): void {
      const before = levels.get(id);
      if (!before) return;
      const read = readRows(before.path, nodes, before.displayed);
      if (!read.ok) return fail(id, new Error(read.problem));
      const { displayed } = read;
      const loaded = { ...before, load: { status: "ready" }, totalCount: displayed.rows.length } as const;
      if (displayed === before.displayed) {
        put(id, loaded);
        changed.push(topics.level(id));
        return;
      }

      const detailsByRow = new Map<RowId, readonly DetailLevel[]>();
      for (const row of displayed.rows) {
        const details = before.detailsByRow.get(row.id);
        if (details) {
          if (canExpandDetails(before, row)) detailsByRow.set(row.id, details);
        } else if (displayedRowById(before.displayed, row.id) !== row) {
          const isOpen = canExpandDetails(before, row) && isDetailsExpanded(detailsExpansion, row.id);
          if (isOpen) detailsByRow.set(row.id, openDetails(before, row.id));
        }
      }
      before.detailsByRow.forEach((details, row) => {
        if (!detailsByRow.has(row)) close(details);
      });

      put(id, {
        ...loaded,
        displayed,
        sequence: sequenceOf(displayed.rows, before.sequence),
        detailsByRow,
      });
      changed.push(scopes.levelAll(id));
    },

    openUnder(id: LevelId, row: RowId): void {
      const level = levels.get(id);
      if (!level) return;
      const details = openDetails(level, row);
      put(id, { ...level, detailsByRow: new Map(level.detailsByRow).set(row, details) });
    },

    closeUnder(id: LevelId, row: RowId): void {
      const level = levels.get(id);
      const details = level?.detailsByRow.get(row);
      if (!level || !details) return;
      close(details);
      const detailsByRow = new Map(level.detailsByRow);
      detailsByRow.delete(row);
      put(id, { ...level, detailsByRow });
    },

    finish(): LevelsEdit {
      return {
        levels: {
          levels,
          nextLevelId,
          nextStamp,
          effects,
          levelsRevision: hasOpenedOrClosed ? levelsRevision + 1 : levelsRevision,
        },
        topics: hasOpenedOrClosed ? [topics.levels(), ...changed] : changed,
      };
    },
  };
}

/** The order of `rows`: the same object as `before` when that already says it. */
function sequenceOf(rows: readonly LevelRow[], before: DisplayedRowSequence): DisplayedRowSequence {
  const isUnchanged =
    before.rows.length === rows.length &&
    before.rows.every(({ id, kind, variant }, index) => {
      const row = rows[index];
      return id === row.id && kind === row.kind && variant === row.variant;
    });
  if (isUnchanged) return before;
  return { rows: rows.map(({ id, kind, variant }) => ({ id, renderKey: id, kind, variant })) };
}
