// The grid's state: made from a host's schema, then filled with its tree of rows.
//
// TEMPORARY (pre-core): this covers what the grid does today, which is drawing
// static rows and expanding them. `GridState` grows into (and `SelectableState`
// gives way to) the `DataSync`, `LevelRows`, `Levels` and `Cursor` states once
// those modules exist.

import type { DetailLevel, LevelId, SelectableLevel, SelectableState } from "../../selectors";
import {
  capabilitiesFor,
  childPath,
  detailsExpansion,
  displayedRowById,
  makeRowId,
  namespaceFor,
  rootPath,
  treeNodeForRow,
  type ColId,
  type DefaultExpanded,
  type DisplayedRowSequence,
  type GridPath,
  type LevelRow,
  type RowId,
  type TreeNode,
} from "../shared";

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

export type GridState = SelectableState & {
  /** Fixed for the life of the grid. */
  readonly structure: GridStructure;
  readonly data: readonly TreeNode[];
  /** A path keeps its level id for the life of the grid, so its subscribers survive new data. */
  readonly levelIds: ReadonlyMap<GridPath, LevelId>;
};

const NO_DATA: readonly TreeNode[] = [];

/** A grid whose root level has no rows. They all arrive through `withData`. */
export function createGridState(structure: GridStructure, defaultExpanded: DefaultExpanded): GridState {
  return {
    life: "live",
    hasUnsavedWork: false,
    levelsRevision: 0,
    cursor: { at: "none" },
    structure,
    data: NO_DATA,
    detailsExpansion: detailsExpansion(defaultExpanded),
    ...buildLevels(structure, NO_DATA, { levels: new Map(), levelIds: new Map() }),
  };
}

/** The same grid over new rows, which `problemWithData` has passed. */
export function withData(state: GridState, data: readonly TreeNode[]): GridState {
  return {
    ...state,
    data,
    levelsRevision: state.levelsRevision + 1,
    ...buildLevels(state.structure, data, state),
  };
}

/** The grid after its end. It has no rows or levels, so it keeps none of the host's data alive. */
export function disposedState(state: GridState): GridState {
  return {
    ...state,
    life: "disposed",
    cursor: { at: "none" },
    data: NO_DATA,
    detailsExpansion: detailsExpansion("none"),
    levels: new Map(),
    levelIds: new Map(),
  };
}

/**
 * The levels of a tree of rows. What `previous` already built is handed on as
 * the same objects wherever it still holds, and a view that gets the same
 * objects wakes nobody: the row of a `TreeNode` that is the same object at the
 * same path, with every level under it; the order of a level's rows; and a
 * level all of whose rows are the same.
 */
function buildLevels(
  structure: GridStructure,
  data: readonly TreeNode[],
  previous: Pick<GridState, "levels" | "levelIds">,
): Pick<GridState, "rootLevel" | "levels" | "levelIds"> {
  const levels = new Map<LevelId, SelectableLevel>();
  const levelIds = new Map(previous.levelIds);

  function keepLevels(details: readonly DetailLevel[]): void {
    for (const { id } of details) {
      const level = previous.levels.get(id)!;
      levels.set(id, level);
      level.detailsByRow.forEach(keepLevels);
    }
  }

  function addLevel(levelName: string, path: GridPath, nodes: readonly TreeNode[]): LevelId {
    const levelId = levelIds.get(path) ?? levelIds.size + 1;
    levelIds.set(path, levelId);

    const before = previous.levels.get(levelId);
    const { columns, childLevels } = structure.levels[levelName] ?? { columns: [], childLevels: [] };
    const rows: LevelRow[] = [];
    const rowIndexById = new Map<RowId, number>();
    const detailsByRow = new Map<RowId, readonly DetailLevel[]>();

    for (const node of nodes) {
      const rowId = makeRowId(path, namespaceFor(kindOf(node)), node.rowKey);
      const rowBefore = before && displayedRowById(before.displayed, rowId);
      const isSameNode = rowBefore !== undefined && treeNodeForRow(rowBefore) === node;
      const row = isSameNode ? rowBefore : levelRowFor(rowId, node);
      rowIndexById.set(rowId, rows.length);
      rows.push(row);

      if (isSameNode) {
        const details = before!.detailsByRow.get(rowId);
        if (details) {
          detailsByRow.set(rowId, details);
          keepLevels(details);
        }
        continue;
      }

      if (childLevels.length === 0 || capabilitiesFor(row.kind).expandable !== "toggle") continue;
      detailsByRow.set(
        rowId,
        childLevels.map((childLevelName) => {
          const detailPath = childPath(path, node.rowKey, childLevelName);
          return { id: addLevel(childLevelName, detailPath, childNodesOf(node, childLevelName)), path: detailPath };
        }),
      );
    }

    if (before && isSameList(rows, before.displayed.rows)) {
      levels.set(levelId, before);
      return levelId;
    }
    levels.set(levelId, {
      status: "ready",
      error: undefined,
      abilities: null,
      query: null,
      shownSort: undefined,
      totalCount: rows.length,
      updating: false,
      epoch: 0,
      displayed: { rows, rowIndexById },
      sequence: sequenceOf(rows, before?.sequence),
      colIndexById: new Map(columns.map((column, index) => [column.id, index])),
      rowSelection: new Set(),
      cellRange: null,
      detailsByRow,
    });
    return levelId;
  }

  const rootLevel = addLevel(structure.rootLevel, rootPath(structure.rootLevel), data);
  return { rootLevel, levels, levelIds };
}

function isSameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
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

function kindOf(node: TreeNode): NonNullable<TreeNode["kind"]> {
  return node.kind ?? "record";
}

function levelRowFor(id: RowId, node: TreeNode): LevelRow {
  const kind = kindOf(node);
  return {
    kind,
    id,
    selectable: capabilitiesFor(kind).selectable,
    columns: node.columns,
    source: node,
    ...(node.variant !== undefined ? { variant: node.variant } : {}),
  };
}

function childNodesOf(node: TreeNode, childLevelName: string): readonly TreeNode[] {
  const entry = node.children?.[childLevelName];
  if (!entry) return [];
  return Array.isArray(entry) ? entry : [entry as TreeNode];
}
