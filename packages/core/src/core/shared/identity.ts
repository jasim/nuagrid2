import type { RowNamespace } from "./row-kind";

declare const levelPathBrand: unique symbol;
declare const rowIdBrand: unique symbol;

/**
 * Where a level sits in the data: its root level, then the row and child level
 * of each step down. It is the same for every opening of the level, each of
 * which a `LevelId` names.
 */
export type LevelPath = { readonly [levelPathBrand]: true };
export type RowId = { readonly [rowIdBrand]: true };
export type ColId = string;
export type RowKey = string;
export type Coord = { readonly rowId: RowId; readonly colId: ColId };
/** A cell of the level at `path`. */
export type CellAddress = {
  readonly path: LevelPath;
  readonly rowId: RowId;
  readonly colId: ColId;
};
export type PathEdge = { readonly rowKey: RowKey; readonly levelName: string };

// Internal wire shapes (private — never exported)
type RawPath = [rootLevelName: string, ...edges: [RowKey, string][]];
type RawRowId = [path: LevelPath, namespace: RowNamespace, rowKey: RowKey];

const encodePath = (raw: RawPath): LevelPath =>
  JSON.stringify(raw) as unknown as LevelPath;

const decodePath = (path: LevelPath): RawPath =>
  JSON.parse(path as unknown as string) as RawPath;

const decodeRowId = (rowId: RowId): RawRowId =>
  JSON.parse(rowId as unknown as string) as RawRowId;

// --- LevelPath ---

export function rootPath(rootLevelName: string): LevelPath {
  return encodePath([rootLevelName]);
}

export function childPath(
  parent: LevelPath,
  parentRowKey: RowKey,
  childLevelName: string,
): LevelPath {
  if (parentRowKey === "") throw new Error("childPath: empty rowKey");
  return encodePath([...decodePath(parent), [parentRowKey, childLevelName]]);
}

export function pathLevelName(path: LevelPath): string {
  const [root, ...edges] = decodePath(path);
  return edges.length === 0 ? root : edges[edges.length - 1][1];
}

export function pathDepth(path: LevelPath): number {
  return decodePath(path).length - 1;
}

export function pathParent(path: LevelPath): {
  readonly parent: LevelPath;
  readonly parentRowKey: RowKey;
  readonly childLevelName: string;
} | null {
  const raw = decodePath(path);
  if (raw.length === 1) return null;
  const [parentRowKey, childLevelName] = raw[raw.length - 1] as [RowKey, string];
  return {
    parent: encodePath(raw.slice(0, -1) as RawPath),
    parentRowKey,
    childLevelName,
  };
}

export function pathEdges(path: LevelPath): readonly PathEdge[] {
  const [, ...edges] = decodePath(path);
  return edges.map(([rowKey, levelName]) => ({ rowKey, levelName }));
}

/** Opaque string for React `key` and DOM `data-*` attributes only. */
export function serializePath(path: LevelPath): string {
  return path as unknown as string;
}

// --- RowId ---

export function createRowId(
  path: LevelPath,
  namespace: RowNamespace,
  rowKey: RowKey,
): RowId {
  if (rowKey === "") throw new Error("createRowId: empty rowKey");
  return JSON.stringify([path, namespace, rowKey]) as unknown as RowId;
}

export function createEntityRowId(path: LevelPath, rowKey: RowKey): RowId {
  return createRowId(path, "entity", rowKey);
}

export function rowPath(rowId: RowId): LevelPath {
  return decodeRowId(rowId)[0];
}

export function rowNamespace(rowId: RowId): RowNamespace {
  return decodeRowId(rowId)[1];
}

export function rowKey(rowId: RowId): RowKey {
  // Every read of a row or a cell starts here, and to parse the id would be most of its cost.
  const id = rowId as unknown as string;
  // A quote within a string is escaped, so `","` stands only between two strings, or, for a key that
  // ends in a comma, across the closing quote. A key is never empty, so the search starts before that.
  const key = id.slice(id.lastIndexOf('","', id.length - 6) + 3, -2);
  return key.includes("\\") ? decodeRowId(rowId)[2] : key;
}

/** Opaque string for React `key` and DOM `data-*` attributes only. */
export function serializeRowId(rowId: RowId): string {
  return rowId as unknown as string;
}
