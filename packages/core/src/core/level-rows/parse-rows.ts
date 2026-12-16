// Turns the rows a data source answered with for one level into rows of the grid.
//
// They come from outside the type system as often as not (a server's JSON, an
// `any`), so they are read as `unknown`, and each is checked just before a row
// is made of it. Nothing under a row is read here: each level is fetched alone.

import {
  capabilitiesFor,
  createRowId,
  displayedRowById,
  isTreeBackedRow,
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

export type ParsedRows =
  | { readonly ok: true; readonly displayed: DisplayedRows }
  | { readonly ok: false; readonly error: Error };

/** Rows in the places of those before, and the ones that are other objects. */
export type ParsedRowValues = { readonly displayed: DisplayedRows; readonly changed: readonly RowId[] };

/**
 * The rows of `nodes` when they differ from `before` in values alone: each
 * node stands where a row of its key, kind and variant stood. Then every id
 * keeps its place, so the index carries over, and the keys are unique because
 * they were. It costs one comparison a row, and one copy of the list if any
 * changed. `displayed` is `before` when none did.
 *
 * Null when anything else differs or a node is no row: `parseRows` then parses
 * them all, and says what is wrong.
 */
export function parseRowValues(nodes: unknown, before: DisplayedRows): ParsedRowValues | null {
  if (!Array.isArray(nodes) || nodes.length !== before.rows.length) return null;

  // Found before any row is made, so that rows which moved cost no more than the look.
  const changedAt: number[] = [];
  for (let index = 0; index < nodes.length; index++) {
    const row = before.rows[index];
    const node: unknown = nodes[index];
    if (isRowOf(row, node)) continue;
    if (problemWithNode(node) !== null || !matchesRowIdentity(row, node as TreeNode)) return null;
    changedAt.push(index);
  }
  if (changedAt.length === 0) return { displayed: before, changed: [] };

  const rows = before.rows.slice();
  const changed = changedAt.map((index) => {
    const { id } = rows[index];
    rows[index] = createLevelRow(id, nodes[index] as TreeNode);
    return id;
  });
  return { displayed: { rows, rowIndexById: before.rowIndexById }, changed };
}

/**
 * The rows of the level at `path`, or why the grid cannot show `nodes`. A node
 * that is the same object as `before` is the same row object as before.
 */
export function parseRows(path: GridPath, nodes: unknown, before: DisplayedRows): ParsedRows {
  if (!Array.isArray(nodes)) {
    return parseFailure(`${formatPath(path)}: expected a list of rows, got ${describe(nodes)}`);
  }

  const rows: LevelRow[] = [];
  const rowIndexById = new Map<RowId, number>();
  // Keys are unique in a level whatever the row's kind, which ids do not show: see docs/row-ontology.md.
  const indexByKey = new Map<RowKey, number>();

  // By index, because a list's own iteration is host code and `forEach` skips holes.
  for (let index = 0; index < nodes.length; index++) {
    const node: unknown = nodes[index];
    let row = before.rows[index];
    if (!isRowOf(row, node)) {
      const problem = problemWithNode(node);
      if (problem !== null) return parseFailure(`${formatPath(path)}[${index}]${problem}`);
      row = rowFor(path, node as TreeNode, before);
    }

    const { rowKey } = row.source;
    const duplicateIndex = indexByKey.get(rowKey);
    if (duplicateIndex !== undefined) {
      const level = formatPath(path);
      return parseFailure(`${level}[${index}]${quoted(rowKey)}: ${level}[${duplicateIndex}] already has this rowKey`);
    }
    indexByKey.set(rowKey, index);
    rowIndexById.set(row.id, index);
    rows.push(row);
  }
  return { ok: true, displayed: { rows, rowIndexById } };
}

function parseFailure(problem: string): ParsedRows {
  return { ok: false, error: new Error(problem) };
}

/** Whether `row` was made from this very node, which is immutable, so it is the same row still. */
function isRowOf(row: LevelRow | undefined, node: unknown): row is TreeBackedLevelRow {
  return row !== undefined && isTreeBackedRow(row) && row.source === node;
}

/** Whether `node` has the same row identity as `row`, so only its column values may differ. */
function matchesRowIdentity(row: LevelRow, node: TreeNode): boolean {
  return (
    isTreeBackedRow(row) &&
    row.source.rowKey === node.rowKey &&
    row.kind === kindOf(node) &&
    row.variant === node.variant
  );
}

/** The row of `node`: the one it had in `before`, if it was there at another place in the list. */
function rowFor(path: GridPath, node: TreeNode, before: DisplayedRows): TreeBackedLevelRow {
  const id = createRowId(path, namespaceFor(kindOf(node)), node.rowKey);
  const rowBefore = displayedRowById(before, id);
  return isRowOf(rowBefore, node) ? rowBefore : createLevelRow(id, node);
}

function kindOf(node: TreeNode): TreeBackedLevelRow["kind"] {
  return node.kind ?? "record";
}

function createLevelRow(rowId: RowId, node: TreeNode): TreeBackedLevelRow {
  const kind = kindOf(node);
  return {
    kind,
    id: rowId,
    selectable: capabilitiesFor(kind).selectable,
    columns: node.columns,
    source: node,
    ...(node.variant !== undefined ? { variant: node.variant } : {}),
  };
}

/** Why `node` is not a `TreeNode`, or null when it is one. What its `children` hold is not looked at. */
function problemWithNode(node: unknown): string | null {
  if (!isPlainObject(node)) return `: expected a row, got ${describe(node)}`;
  const { rowKey, kind, columns, children } = node;
  if (typeof rowKey !== "string" || rowKey === "") {
    return `: rowKey must be a non-empty string, got ${describe(rowKey)}`;
  }
  if (kind !== undefined && !(treeNodeKinds as readonly unknown[]).includes(kind)) {
    return `${quoted(rowKey)}: unknown kind ${describe(kind)}`;
  }
  if (!isPlainObject(columns)) return `${quoted(rowKey)}: columns must be an object, got ${describe(columns)}`;
  if (children !== undefined && !isPlainObject(children)) {
    return `${quoted(rowKey)}: children must be an object with a list for each child level, got ${describe(children)}`;
  }
  return null;
}

/** Formats a level path for error messages: `orders (rowKey "1") > lines`. */
function formatPath(path: GridPath): string {
  const above = pathParent(path);
  if (above === null) return pathLevelName(path);
  return `${formatPath(above.parent)}${quoted(above.parentRowKey)} > ${above.childLevelName}`;
}

function quoted(rowKey: RowKey): string {
  return ` (rowKey ${JSON.stringify(rowKey)})`;
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "a list";
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  return value === undefined ? "nothing" : `a value of type ${typeof value}`;
}
