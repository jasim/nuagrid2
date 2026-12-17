// One level's displayed rows, over the node table its data source gave. A row
// is made when it is first read, so a level costs what is read of it and not
// what it has.
//
// A row whose `TreeNode` is the same object stays the same row object, and an
// order that is the same stays the same object, so a view of either that did
// not change wakes nobody.

import {
  createNodeTable,
  isNodeArrangement,
  isNodeTable,
  NO_NODES,
  nodeAt,
  nodeCount,
  nodeTableChange,
  positionOf,
  type NodeArrangement,
  type NodeTable,
} from "../node-table";
import {
  capabilitiesFor,
  createRowId,
  namespaceFor,
  pathLevelName,
  pathParent,
  rowKey,
  type GridPath,
  type LevelRow,
  type RowId,
  type RowKind,
  type RowsChange,
  type TreeBackedLevelRow,
  type TreeNode,
} from "../shared";

/** The rows of a level, with their values. By convention, only the functions here read its fields. */
export type DisplayedRows = {
  readonly path: GridPath;
  readonly nodes: NodeTable | NodeArrangement;
  readonly rowByNode: RowByNode;
};

/** The rows at one moment. By convention, only the functions here read its fields or make a new one. */
export type LevelRows = {
  readonly displayed: DisplayedRows;
  readonly sequence: DisplayedRowSequence;
};

/**
 * The order of the rows, without their values: the same object for as long as
 * the order is. By convention, only the functions here read its fields.
 */
export type DisplayedRowSequence = {
  /** As they were when the order last changed, so the values in them may be old. */
  readonly displayed: DisplayedRows;
};

/** The rows made so far, for as long as their nodes are in use, so that reading one again gives the same object. */
type RowByNode = WeakMap<TreeNode, TreeBackedLevelRow>;

export type DisplayedRowRef = {
  readonly id: RowId;
  // What a renderer keys the row's element by. It is the id, except that a
  // saved draft, whose id changes, keeps the key and so the element it had.
  readonly renderKey: RowId;
  readonly kind: RowKind;
  readonly variant?: string;
};

/** The rows of the level at `path`, before any have come. */
export function createLevelRows(path: GridPath): LevelRows {
  const displayed: DisplayedRows = { path, nodes: NO_NODES, rowByNode: new WeakMap() };
  return { displayed, sequence: { displayed } };
}

export type ReplaceNodesResult =
  /** `change` is null when they are the rows there were, and then `rows` is the same object. */
  | { readonly ok: true; readonly rows: LevelRows; readonly change: RowsChange | null }
  /** The grid cannot show what came. */
  | { readonly ok: false; readonly error: Error };

/** Puts what the data source answered with, a list, a node table or an arrangement of one, in place of the nodes that `rows` were made from. */
export function replaceNodes(rows: LevelRows, answered: unknown): ReplaceNodesResult {
  const { path, nodes: previous, rowByNode } = rows.displayed;
  let nodes: NodeTable | NodeArrangement;
  if (isNodeTable(answered) || isNodeArrangement(answered)) nodes = answered;
  else {
    const made = createNodeTable(answered, { previous: isNodeTable(previous) ? previous : undefined, label: formatPath(path) });
    if (!made.ok) return { ok: false, error: new Error(made.problem) };
    nodes = made.table;
  }

  const change = nodeTableChange(previous, nodes);
  if (change === null) return { ok: true, rows, change };
  const displayed: DisplayedRows = { path, nodes, rowByNode };
  if (change.kind === "order") {
    return { ok: true, rows: { displayed, sequence: { displayed } }, change };
  }
  const { positions } = change;
  const rowIds = positions === "all" ? positions : positions.map((position) => rowIdOf(path, nodeAt(nodes, position)!));
  return { ok: true, rows: { displayed, sequence: rows.sequence }, change: { kind: "values", rowIds } };
}

// -- Reading the order and the rows --

export function rowCount(rows: DisplayedRows | DisplayedRowSequence): number {
  return nodeCount(("displayed" in rows ? rows.displayed : rows).nodes);
}

/** The rows, with their values. */
export function displayedRows(rows: LevelRows): DisplayedRows {
  return rows.displayed;
}

/** The order of the rows, without their values. */
export function rowSequence(rows: LevelRows): DisplayedRowSequence {
  return rows.sequence;
}

/** What a renderer needs to mount the rows from position `from` up to `to`. */
export function rowRefsBetween(sequence: DisplayedRowSequence, from: number, to: number): readonly DisplayedRowRef[] {
  return readRange(sequence.displayed, from, to, ({ id, kind, variant }) => ({ id, renderKey: id, kind, variant }));
}

/** The rows from position `from` up to `to`, with their values. */
export function rowsBetween(rows: DisplayedRows, from: number, to: number): readonly LevelRow[] {
  return readRange(rows, from, to, (row) => row);
}

/** Where a row is displayed, or -1 when it is not. */
function rowPosition({ path, nodes }: DisplayedRows, rowId: RowId): number {
  const position = positionOf(nodes, rowKey(rowId));
  // The key may be that of a row of another kind, or on another level.
  return position >= 0 && rowIdOf(path, nodeAt(nodes, position)!) === rowId ? position : -1;
}

export function displayedRow(rows: DisplayedRows, rowId: RowId): LevelRow | undefined {
  const node = nodeAt(rows.nodes, positionOf(rows.nodes, rowKey(rowId)));
  const row = node && levelRowOf(rows, node);
  return row?.id === rowId ? row : undefined;
}

/** The ids of `candidates` that are displayed, or with "all" of every row, in the order they are. */
export function displayedAmong(rows: DisplayedRows, candidates: readonly RowId[] | "all"): readonly RowId[] {
  if (candidates === "all") return rowsBetween(rows, 0, rowCount(rows)).map(({ id }) => id);
  return candidates
    .map((rowId) => ({ rowId, position: rowPosition(rows, rowId) }))
    .filter(({ position }) => position >= 0)
    .sort((a, b) => a.position - b.position)
    .map(({ rowId }) => rowId);
}

function readRange<T>(
  rows: DisplayedRows,
  from: number,
  to: number,
  read: (row: LevelRow) => T,
): readonly T[] {
  const found: T[] = [];
  const end = Math.min(to, rowCount(rows));
  for (let position = Math.max(0, from); position < end; position++) {
    found.push(read(levelRowOf(rows, nodeAt(rows.nodes, position)!)));
  }
  return found;
}

// -- Making a row --

function levelRowOf({ path, rowByNode }: DisplayedRows, node: TreeNode): TreeBackedLevelRow {
  let row = rowByNode.get(node);
  if (row === undefined) {
    row = createLevelRow(rowIdOf(path, node), node);
    rowByNode.set(node, row);
  }
  return row;
}

function kindOf(node: TreeNode): TreeBackedLevelRow["kind"] {
  return node.kind ?? "record";
}

function rowIdOf(path: GridPath, node: TreeNode): RowId {
  return createRowId(path, namespaceFor(kindOf(node)), node.rowKey);
}

function createLevelRow(rowId: RowId, node: TreeNode): TreeBackedLevelRow {
  const kind = kindOf(node);
  return {
    kind,
    id: rowId,
    selectable: capabilitiesFor(kind).selectable,
    values: node.values,
    source: node,
    ...(node.variant !== undefined ? { variant: node.variant } : {}),
  };
}

/** Formats a level path for error messages: `orders (rowKey "1") > lines`. */
function formatPath(path: GridPath): string {
  const above = pathParent(path);
  if (above === null) return pathLevelName(path);
  return `${formatPath(above.parent)} (rowKey ${JSON.stringify(above.parentRowKey)}) > ${above.childLevelName}`;
}
