// The levels that are open, and the rows in them.
//
// A level exists only while it is on show: the root, and the levels under each
// expanded row. The rows under a collapsed row are not read, checked or stored
// until it is expanded, and what was stored for them goes when it collapses.
//
// The host's rows are read once, here. They come from outside the type system
// as often as not (a server's JSON, an `any`), so they are read as `unknown`,
// and each is checked as it is turned into a row of the grid.

import {
  canExpandDetails,
  scopes,
  topics,
  type DetailLevel,
  type LevelId,
  type SelectableLevel,
  type SelectableState,
  type TopicScope,
} from "../../selectors";
import {
  capabilitiesFor,
  childPath,
  displayedRowById,
  isExpanded,
  isTreeBackedRow,
  makeEntityRowId,
  makeRowId,
  namespaceFor,
  pathLevelName,
  pathParent,
  rowPath,
  treeNodeKinds,
  type ColId,
  type DisplayedRowSequence,
  type GridPath,
  type LevelRow,
  type RowId,
  type RowKey,
  type TreeBackedLevelRow,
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

const NO_CHILD_LEVELS: readonly string[] = [];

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

/** A problem with the host's rows, or null when there is none. */
type Problem = string | null;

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

  function fill(levelId: LevelId, path: GridPath, nodes: unknown): Problem {
    if (!Array.isArray(nodes)) return `${placeOf(path)}: expected a list of rows, got ${describe(nodes)}`;

    const before = levels.get(levelId);
    if (before && holdsExactly(before, nodes)) return null;

    const { columns, childLevels } = structure.levels[pathLevelName(path)] ?? {
      columns: [],
      childLevels: NO_CHILD_LEVELS,
    };
    const rows: LevelRow[] = [];
    const rowIndexById = new Map<RowId, number>();
    const detailsByRow = new Map<RowId, readonly DetailLevel[]>();
    const summaryKeys: RowKey[] = [];

    // By index, because a list's own iteration is host code and `forEach` skips holes.
    for (let index = 0; index < nodes.length; index++) {
      const node: unknown = nodes[index];
      const inPlace = before?.displayed.rows[index];
      let row: TreeBackedLevelRow;
      let isSameNode = true;
      if (inPlace && isRowOf(inPlace, node)) {
        row = inPlace;
      } else {
        if (!isTreeNode(node)) return `${placeOf(path)}[${index}]${problemWithRow(node)}`;
        const rowId = makeRowId(path, namespaceFor(kindOf(node)), node.rowKey);
        const rowBefore = before && displayedRowById(before.displayed, rowId);
        isSameNode = rowBefore !== undefined && isRowOf(rowBefore, node);
        row = isSameNode ? (rowBefore as TreeBackedLevelRow) : levelRowFor(rowId, node);
      }

      rows.push(row);
      rowIndexById.set(row.id, index);
      if (rowIndexById.size !== rows.length) return problemWithKeys(path, nodes);
      if (row.kind === "summary") summaryKeys.push(row.source.rowKey);

      let details = before?.detailsByRow.get(row.id);
      if (!isSameNode) {
        if (!canExpandDetails({ childLevels }, row) || !isExpanded(detailsExpansion, row.id)) continue;
        details ??= newDetails(path, row.source.rowKey, childLevels);
        const problem = fillDetails(details, row.source);
        if (problem !== null) return problem;
      }
      if (details) detailsByRow.set(row.id, details);
    }

    // A summary has its own namespace of row ids, but no key of its own: see docs/row-ontology.md.
    if (summaryKeys.some((key) => rowIndexById.has(makeEntityRowId(path, key)))) return problemWithKeys(path, nodes);

    before?.detailsByRow.forEach((details, rowId) => {
      if (!detailsByRow.has(rowId)) close(details);
    });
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
      colIndexById: before?.colIndexById ?? new Map(columns.map((column, index) => [column.id, index])),
      rowSelection: new Set(),
      cellRange: null,
      childLevels,
      detailsByRow,
    });
    if (before) changed.push(levelId);
    return null;
  }

  function newDetails(path: GridPath, rowKey: RowKey, childLevels: readonly string[]): readonly DetailLevel[] {
    hasOpenedOrClosed = true;
    return childLevels.map((name) => ({ id: nextLevelId++, path: childPath(path, rowKey, name) }));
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
      if (!level || !isTreeBackedRow(row)) return null;
      const details = newDetails(rowPath(row.id), row.source.rowKey, level.childLevels);
      const problem = fillDetails(details, row.source);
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

function holdsExactly({ displayed }: SelectableLevel, nodes: readonly unknown[]): boolean {
  if (displayed.rows.length !== nodes.length) return false;
  return displayed.rows.every((row, index) => isRowOf(row, nodes[index]));
}

/** Whether `row` was made from this very node, which is immutable, so it is the same row still. */
function isRowOf(row: LevelRow, node: unknown): row is TreeBackedLevelRow {
  return isTreeBackedRow(row) && row.source === node;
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

function kindOf(node: TreeNode): TreeBackedLevelRow["kind"] {
  return node.kind ?? "record";
}

function levelRowFor(id: RowId, node: TreeNode): TreeBackedLevelRow {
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

/** The rows a node has for one child level. A single child may be given without a list around it. */
function childNodesOf(node: TreeNode, childLevelName: string): unknown {
  const entry: unknown = node.children?.[childLevelName];
  if (entry === undefined) return [];
  return isRecord(entry) ? [entry] : entry;
}

/** Whether the grid can make a row of `node`. Its children are checked when they are opened. */
function isTreeNode(node: unknown): node is TreeNode {
  return isRecord(node) && isRowKey(node.rowKey) && isTreeNodeKind(node.kind) && isRecord(node.columns);
}

/** Says why `isTreeNode` refuses `node`. */
function problemWithRow(node: unknown): string {
  if (!isRecord(node)) return `: expected a row, got ${describe(node)}`;
  const { rowKey, kind, columns } = node;
  if (!isRowKey(rowKey)) return `: rowKey must be a non-empty string, got ${describe(rowKey)}`;
  const row = ` (rowKey ${JSON.stringify(rowKey)})`;
  if (!isTreeNodeKind(kind)) return `${row}: unknown kind ${describe(kind)}`;
  return `${row}: columns must be an object, got ${describe(columns)}`;
}

/** Says which two rows of a level share a key. Run only once they are known to. */
function problemWithKeys(path: GridPath, nodes: readonly TreeNode[]): string {
  const level = placeOf(path);
  const indexByKey = new Map<RowKey, number>();
  for (const [index, { rowKey }] of nodes.entries()) {
    const twin = indexByKey.get(rowKey);
    if (twin !== undefined) {
      return `${level}[${index}] (rowKey ${JSON.stringify(rowKey)}): ${level}[${twin}] already has this rowKey`;
    }
    indexByKey.set(rowKey, index);
  }
  return `${level}: two rows have the same rowKey`;
}

/** Where a level is, for a message: `orders (rowKey "1") > lines`. */
function placeOf(path: GridPath): string {
  const above = pathParent(path);
  if (above === null) return pathLevelName(path);
  return `${placeOf(above.parent)} (rowKey ${JSON.stringify(above.parentRowKey)}) > ${above.childLevelName}`;
}

function isRowKey(value: unknown): value is RowKey {
  return typeof value === "string" && value !== "";
}

function isTreeNodeKind(value: unknown): value is TreeNode["kind"] {
  return value === undefined || (treeNodeKinds as readonly unknown[]).includes(value);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "a list";
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  return value === undefined ? "nothing" : `a value of type ${typeof value}`;
}
