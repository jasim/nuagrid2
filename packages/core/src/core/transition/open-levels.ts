// The levels that are open, and the rows in them.
//
// A level exists only while it is on show: the root, and the levels under each
// expanded row. The rows under a collapsed row are not read, checked or stored
// until it is expanded, and what was stored for them goes when it collapses.

import {
  canExpandDetails,
  scopes,
  topics,
  type DetailLevel,
  type LevelId,
  type SelectableState,
  type TopicScope,
} from "../../selectors";
import {
  childPath,
  displayedRowById,
  isDetailsExpanded,
  pathLevelName,
  rowPath,
  treeNodeForRow,
  type ColId,
  type DisplayedRowSequence,
  type GridPath,
  type LevelRow,
  type RowId,
  type TreeNode,
} from "../shared";
import { childNodesOf, readRows, type Problem } from "./read-rows";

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

/** What the open levels are made from, and the levels themselves. */
export type LevelsState = Pick<SelectableState, "levels" | "levelsRevision" | "detailsExpansion"> & {
  /** Fixed for the life of the grid. */
  readonly structure: GridStructure;
  /** The id of the next level to open. An id is never used again, so it names one opening of one level. */
  readonly nextLevelId: LevelId;
};

/** A change to the open levels, with the topics it may have changed; or what is wrong with the rows, and where. */
export type LevelsEdit =
  | {
      readonly ok: true;
      readonly levels: Pick<LevelsState, "levels" | "levelsRevision" | "nextLevelId">;
      readonly topics: readonly TopicScope[];
    }
  | { readonly ok: false; readonly message: string };

/** Puts `nodes` in the level at `path`, in place of the rows it had. */
export function withRows(state: LevelsState, level: LevelId, path: GridPath, nodes: unknown): LevelsEdit {
  return editLevels(state, (editor) => editor.fill(level, path, nodes));
}

/** Opens the levels under a row, as `state.detailsExpansion` has them. */
export function withDetailsOpen(state: LevelsState, level: LevelId, row: LevelRow): LevelsEdit {
  return editLevels(state, (editor) => editor.openUnder(level, row));
}

/** Closes the levels under a row, and those open below them. */
export function withDetailsClosed(state: LevelsState, level: LevelId, row: RowId): LevelsEdit {
  return editLevels(state, (editor) => editor.closeUnder(level, row));
}

function editLevels(state: LevelsState, edit: (editor: ReturnType<typeof levelsEditor>) => Problem): LevelsEdit {
  const editor = levelsEditor(state);
  const problem = edit(editor);
  return problem === null ? editor.finish() : { ok: false, message: problem };
}

/**
 * Works on a copy of the levels, and notes what changes as it goes. What a
 * level already had is kept as the same objects wherever it still holds, and a
 * view that gets the same objects wakes nobody: the row of a `TreeNode` that is
 * the same object, with every level under it; the order of a level's rows; and
 * a level all of whose rows are the same.
 */
function levelsEditor({ structure, detailsExpansion, levelsRevision, ...state }: LevelsState) {
  const levels = new Map(state.levels);
  let nextLevelId = state.nextLevelId;
  const changed: LevelId[] = [];
  let hasOpenedOrClosed = false;

  /** Puts `nodes` in a level, and brings the levels under its rows in line with them. */
  function fill(levelId: LevelId, path: GridPath, nodes: unknown): Problem {
    const before = levels.get(levelId);
    const read = readRows(path, nodes, before?.displayed);
    if (!read.ok) return read.problem;
    const { displayed } = read;
    if (displayed === before?.displayed) return null;

    const { columns, childLevels } = structure.levels[pathLevelName(path)] ?? { columns: [], childLevels: [] };
    const detailsByRow = new Map<RowId, readonly DetailLevel[]>();
    for (const row of displayed.rows) {
      let details = before?.detailsByRow.get(row.id);
      const isSameRow = before !== undefined && displayedRowById(before.displayed, row.id) === row;
      if (!isSameRow) {
        const node = treeNodeForRow(row);
        if (!node || !canExpandDetails({ childLevels }, row) || !isDetailsExpanded(detailsExpansion, row.id)) continue;
        details ??= newDetails(path, node, childLevels);
        const problem = fillDetails(details, node);
        if (problem !== null) return problem;
      }
      if (details) detailsByRow.set(row.id, details);
    }
    before?.detailsByRow.forEach((details, rowId) => {
      if (!detailsByRow.has(rowId)) close(details);
    });

    levels.set(levelId, {
      status: "ready",
      error: undefined,
      abilities: null,
      query: null,
      shownSort: undefined,
      totalCount: displayed.rows.length,
      updating: false,
      epoch: 0,
      displayed,
      sequence: sequenceOf(displayed.rows, before?.sequence),
      colIndexById: before?.colIndexById ?? new Map(columns.map((column, index) => [column.id, index])),
      rowSelection: new Set(),
      cellRange: null,
      childLevels,
      detailsByRow,
    });
    if (before) changed.push(levelId);
    return null;
  }

  /** Ids for the levels under the row of `node`, in the level at `path`. `fillDetails` makes the levels. */
  function newDetails(path: GridPath, node: TreeNode, childLevels: readonly string[]): readonly DetailLevel[] {
    hasOpenedOrClosed = true;
    return childLevels.map((name) => ({ id: nextLevelId++, path: childPath(path, node.rowKey, name) }));
  }

  function fillDetails(details: readonly DetailLevel[], node: TreeNode): Problem {
    for (const { id, path } of details) {
      const problem = fill(id, path, childNodesOf(node, pathLevelName(path)));
      if (problem !== null) return problem;
    }
    return null;
  }

  function close(details: readonly DetailLevel[]): void {
    hasOpenedOrClosed = true;
    for (const { id } of details) {
      const level = levels.get(id);
      levels.delete(id);
      changed.push(id);
      level?.detailsByRow.forEach(close);
    }
  }

  return {
    fill,

    openUnder(levelId: LevelId, row: LevelRow): Problem {
      const level = levels.get(levelId);
      const node = treeNodeForRow(row);
      if (!level || !node) return null;
      const details = newDetails(rowPath(row.id), node, level.childLevels);
      const problem = fillDetails(details, node);
      if (problem !== null) return problem;
      levels.set(levelId, { ...level, detailsByRow: new Map(level.detailsByRow).set(row.id, details) });
      return null;
    },

    closeUnder(levelId: LevelId, rowId: RowId): Problem {
      const level = levels.get(levelId);
      const details = level?.detailsByRow.get(rowId);
      if (!level || !details) return null;
      close(details);
      const detailsByRow = new Map(level.detailsByRow);
      detailsByRow.delete(rowId);
      levels.set(levelId, { ...level, detailsByRow });
      return null;
    },

    finish(): LevelsEdit {
      return {
        ok: true,
        levels: {
          levels,
          nextLevelId,
          levelsRevision: hasOpenedOrClosed ? levelsRevision + 1 : levelsRevision,
        },
        topics: [...(hasOpenedOrClosed ? [topics.levels()] : []), ...changed.map(scopes.levelAll)],
      };
    },
  };
}

/** The order of `rows`: the same object as `before` when that already says it. */
function sequenceOf(rows: readonly LevelRow[], before: DisplayedRowSequence | undefined): DisplayedRowSequence {
  const isUnchanged =
    before?.rows.length === rows.length &&
    before.rows.every(({ id, kind, variant }, index) => {
      const row = rows[index];
      return id === row.id && kind === row.kind && variant === row.variant;
    });
  if (isUnchanged) return before;
  return { rows: rows.map(({ id, kind, variant }) => ({ id, renderKey: id, kind, variant })) };
}
