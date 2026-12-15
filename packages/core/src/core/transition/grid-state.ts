// The grid's state, built from a host's schema and its tree of rows.
//
// TEMPORARY (pre-core): this covers what the grid does today, which is drawing
// static rows and expanding them. `GridState` grows into (and `SelectableState`
// gives way to) the `DataSync`, `LevelRows`, `Levels` and `Cursor` states once
// those modules exist.

import type { LevelId, SelectableLevel, SelectableState } from "../../selectors";
import {
  capabilitiesFor,
  childPath,
  makeRowId,
  namespaceFor,
  rootPath,
  type ColId,
  type GridPath,
  type LevelRow,
  type RowId,
  type RowKey,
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

/** Which rows start expanded: every row, none, or the rows with these keys on any level. */
export type DefaultExpanded = "all" | "none" | readonly RowKey[];

export type GridState = SelectableState & {
  readonly structure: GridStructure;
  readonly data: readonly TreeNode[];
  /**
   * Every row the user or the host left expanded, including rows the current
   * data lacks, so a row that leaves and comes back is still expanded.
   * `SelectableLevel.detailsExpanded` holds the ones that are displayed.
   */
  readonly expandedRows: ReadonlySet<RowId>;
  /** A path keeps its level id for the life of the grid, so its subscribers survive new data. */
  readonly levelIds: ReadonlyMap<GridPath, LevelId>;
};

export function createGridState(
  structure: GridStructure,
  data: readonly TreeNode[],
  defaultExpanded: DefaultExpanded,
): GridState {
  const startsExpanded = expansionRule(defaultExpanded);
  const built = buildLevels(structure, data, new Map(), startsExpanded);
  const expandedRows = new Set<RowId>();
  for (const level of built.levels.values()) {
    for (const rowId of level.detailsExpanded) expandedRows.add(rowId);
  }
  return {
    life: "live",
    hasUnsavedWork: false,
    levelsRevision: 0,
    cursor: { at: "none" },
    structure,
    data,
    expandedRows,
    ...built,
  };
}

/** The same grid over new rows or a new structure. Rows not seen before start collapsed. */
export function withData(state: GridState, structure: GridStructure, data: readonly TreeNode[]): GridState {
  return {
    ...state,
    structure,
    data,
    levelsRevision: state.levelsRevision + 1,
    ...buildLevels(structure, data, state.levelIds, (rowId) => state.expandedRows.has(rowId)),
  };
}

/** Whether a row has detail levels to show or hide. */
export function rowHasDetails(level: SelectableLevel, rowId: RowId): boolean {
  return (level.childrenByRow.get(rowId)?.length ?? 0) > 0;
}

type ExpansionRule = (rowId: RowId, rowKey: RowKey) => boolean;

function expansionRule(defaultExpanded: DefaultExpanded): ExpansionRule {
  if (defaultExpanded === "all") return () => true;
  if (defaultExpanded === "none") return () => false;
  const rowKeys = new Set(defaultExpanded);
  return (_rowId, rowKey) => rowKeys.has(rowKey);
}

function buildLevels(
  structure: GridStructure,
  data: readonly TreeNode[],
  knownLevelIds: ReadonlyMap<GridPath, LevelId>,
  isExpanded: ExpansionRule,
): Pick<GridState, "rootLevel" | "levels" | "levelIds"> {
  const levels = new Map<LevelId, SelectableLevel>();
  const levelIds = new Map(knownLevelIds);

  function addLevel(levelName: string, path: GridPath, nodes: readonly TreeNode[]): LevelId {
    const levelId = levelIds.get(path) ?? levelIds.size + 1;
    levelIds.set(path, levelId);

    const { columns, childLevels } = structure.levels[levelName] ?? { columns: [], childLevels: [] };
    const rows: LevelRow[] = [];
    const rowIndexById = new Map<RowId, number>();
    const detailsExpanded = new Set<RowId>();
    const childrenByRow = new Map<RowId, readonly LevelId[]>();

    for (const node of nodes) {
      const row = levelRowFor(path, node);
      rowIndexById.set(row.id, rows.length);
      rows.push(row);

      if (childLevels.length === 0 || capabilitiesFor(row.kind).expandable !== "toggle") continue;
      childrenByRow.set(
        row.id,
        childLevels.map((childLevelName) =>
          addLevel(childLevelName, childPath(path, node.rowKey, childLevelName), childNodesOf(node, childLevelName)),
        ),
      );
      if (isExpanded(row.id, node.rowKey)) detailsExpanded.add(row.id);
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
      sequence: { rows: rows.map(({ id, kind, variant }) => ({ id, kind, variant })) },
      colIndexById: new Map(columns.map((column, index) => [column.id, index])),
      rowSelection: new Set(),
      cellRange: null,
      detailsExpanded,
      childrenByRow,
    });
    return levelId;
  }

  const rootLevel = addLevel(structure.rootLevel, rootPath(structure.rootLevel), data);
  return { rootLevel, levels, levelIds };
}

function levelRowFor(path: GridPath, node: TreeNode): LevelRow {
  const kind = node.kind ?? "record";
  return {
    kind,
    id: makeRowId(path, namespaceFor(kind), node.rowKey),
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
