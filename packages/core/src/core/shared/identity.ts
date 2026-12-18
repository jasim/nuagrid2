import type { RowId } from "./row-id";

declare const levelPathBrand: unique symbol;

/**
 * Where a level sits in the data: its root level, then the row and child level
 * of each step down. It is the same for every opening of the level, each of
 * which a `LevelId` names.
 */
export type LevelPath = { readonly [levelPathBrand]: true };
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

const encodePath = (raw: RawPath): LevelPath =>
  JSON.stringify(raw) as unknown as LevelPath;

const decodePath = (path: LevelPath): RawPath =>
  JSON.parse(path as unknown as string) as RawPath;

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
