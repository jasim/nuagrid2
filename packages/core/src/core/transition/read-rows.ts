// Turns the rows a host gives for one level into rows of the grid.
//
// They come from outside the type system as often as not (a server's JSON, an
// `any`), so they are read as `unknown`, and each is checked just before a row
// is made of it. Nothing under a row is read here: see `open-levels.ts`.

import {
  capabilitiesFor,
  displayedRowById,
  isTreeBackedRow,
  makeRowId,
  namespaceFor,
  pathLevelName,
  pathParent,
  treeNodeKinds,
  type DisplayedRows,
  type GridPath,
  type LevelRow,
  type RowId,
  type RowKey,
  type TreeBackedLevelRow,
  type TreeNode,
} from "../shared";

/** What is wrong with the host's rows, and where; or null when nothing is. */
export type Problem = string | null;

export type ReadRows =
  | { readonly ok: true; readonly displayed: DisplayedRows }
  | { readonly ok: false; readonly problem: string };

/**
 * The rows of the level at `path`. A node that is the same object as `before`
 * is the same row object as before, and a list of the same nodes is `before`.
 */
export function readRows(path: GridPath, nodes: unknown, before: DisplayedRows | undefined): ReadRows {
  if (!Array.isArray(nodes)) {
    return { ok: false, problem: `${placeOf(path)}: expected a list of rows, got ${describe(nodes)}` };
  }
  if (before && before.rows.length === nodes.length && before.rows.every((row, index) => isRowOf(row, nodes[index]))) {
    return { ok: true, displayed: before };
  }

  const rows: LevelRow[] = [];
  const rowIndexById = new Map<RowId, number>();
  // Keys are unique in a level whatever the row's kind, which ids do not show: see docs/row-ontology.md.
  const indexByKey = new Map<RowKey, number>();

  // By index, because a list's own iteration is host code and `forEach` skips holes.
  for (let index = 0; index < nodes.length; index++) {
    const node: unknown = nodes[index];
    let row = before?.rows[index];
    if (!isRowOf(row, node)) {
      const problem = problemWithNode(node);
      if (problem !== null) return { ok: false, problem: `${placeOf(path)}[${index}]${problem}` };
      row = rowFor(path, node as TreeNode, before);
    }

    const { rowKey } = row.source;
    const twin = indexByKey.get(rowKey);
    if (twin !== undefined) {
      const level = placeOf(path);
      return { ok: false, problem: `${level}[${index}]${quoted(rowKey)}: ${level}[${twin}] already has this rowKey` };
    }
    indexByKey.set(rowKey, index);
    rowIndexById.set(row.id, index);
    rows.push(row);
  }
  return { ok: true, displayed: { rows, rowIndexById } };
}

/** The rows a node has for one child level, unchecked. A single child may be given without a list around it. */
export function childNodesOf(node: TreeNode, childLevelName: string): unknown {
  const entry: unknown = node.children?.[childLevelName];
  if (entry === undefined) return [];
  return isRecord(entry) ? [entry] : entry;
}

/** Whether `row` was made from this very node, which is immutable, so it is the same row still. */
function isRowOf(row: LevelRow | undefined, node: unknown): row is TreeBackedLevelRow {
  return row !== undefined && isTreeBackedRow(row) && row.source === node;
}

/** The row of `node`: the one it had in `before`, if it was there at another place in the list. */
function rowFor(path: GridPath, node: TreeNode, before: DisplayedRows | undefined): TreeBackedLevelRow {
  const kind = node.kind ?? "record";
  const id = makeRowId(path, namespaceFor(kind), node.rowKey);
  const rowBefore = before && displayedRowById(before, id);
  if (isRowOf(rowBefore, node)) return rowBefore;
  return {
    kind,
    id,
    selectable: capabilitiesFor(kind).selectable,
    columns: node.columns,
    source: node,
    ...(node.variant !== undefined ? { variant: node.variant } : {}),
  };
}

/** Why `node` is not a `TreeNode`, or null when it is one. What its `children` hold is checked when they are read. */
function problemWithNode(node: unknown): Problem {
  if (!isRecord(node)) return `: expected a row, got ${describe(node)}`;
  const { rowKey, kind, columns, children } = node;
  if (typeof rowKey !== "string" || rowKey === "") {
    return `: rowKey must be a non-empty string, got ${describe(rowKey)}`;
  }
  if (kind !== undefined && !(treeNodeKinds as readonly unknown[]).includes(kind)) {
    return `${quoted(rowKey)}: unknown kind ${describe(kind)}`;
  }
  if (!isRecord(columns)) return `${quoted(rowKey)}: columns must be an object, got ${describe(columns)}`;
  if (children !== undefined && !isRecord(children)) {
    return `${quoted(rowKey)}: children must be an object with a list for each child level, got ${describe(children)}`;
  }
  return null;
}

/** Where a level is, for a message: `orders (rowKey "1") > lines`. */
function placeOf(path: GridPath): string {
  const above = pathParent(path);
  if (above === null) return pathLevelName(path);
  return `${placeOf(above.parent)}${quoted(above.parentRowKey)} > ${above.childLevelName}`;
}

function quoted(rowKey: RowKey): string {
  return ` (rowKey ${JSON.stringify(rowKey)})`;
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
