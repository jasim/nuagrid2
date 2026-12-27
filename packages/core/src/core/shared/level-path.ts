import { isRowKey, type RowKey } from "./identity";

// ============================================================================
// Types
// ============================================================================

declare const levelPathBrand: unique symbol;

/**
 * Where a level sits in the data: its root level, then the row and child level
 * of each step down. It names the level: at most one level is open at a path.
 */
export type LevelPath = { readonly [levelPathBrand]: true };
export type PathEdge = { readonly rowKey: RowKey; readonly levelName: string };

// ============================================================================
// Constructors
// ============================================================================

/** The path of the root level, by its name in the schema. */
export function root(rootLevelName: string): LevelPath {
  return encodePath([rootLevelName]);
}

/** The path of the level `childLevelName` under the row `parentRowKey` of the level at `parent`. Throws for a key that is not `isRowKey`. */
export function child(parentPath: LevelPath, parentRowKey: RowKey, childLevelName: string): LevelPath {
  if (!isRowKey(parentRowKey)) throw new Error("LevelPath.child: empty rowKey");
  return encodePath([...decodePath(parentPath), [parentRowKey, childLevelName]]);
}

// ============================================================================
// Reads
// ============================================================================

/** The name in the schema of the level at `path`. */
export function levelName(path: LevelPath): string {
  const [root, ...edges] = decodePath(path);
  return edges.length === 0 ? root : edges[edges.length - 1][1];
}

/** How many levels are above this one: 0 for the root. */
export function depth(path: LevelPath): number {
  return decodePath(path).length - 1;
}

/** The level above, with the row and the child level that lead down to `path`, or null for the root. */
export function parent(path: LevelPath): {
  readonly parentPath: LevelPath;
  readonly parentRowKey: RowKey;
  readonly childLevelName: string;
} | null {
  const raw = decodePath(path);
  if (raw.length === 1) return null;
  const [parentRowKey, childLevelName] = raw[raw.length - 1] as [RowKey, string];
  return {
    parentPath: encodePath(raw.slice(0, -1) as RawPath),
    parentRowKey,
    childLevelName,
  };
}

/** Each step down from the root to `path`: a row, and the child level under it. */
export function edges(path: LevelPath): readonly PathEdge[] {
  const [, ...edges] = decodePath(path);
  return edges.map(([rowKey, levelName]) => ({ rowKey, levelName }));
}

/**
 * Opaque string for React `key` and DOM `data-*` attributes only. It never
 * holds a control character, which `RowId` relies on to divide its parts.
 */
export function serialize(path: LevelPath): string {
  return path as unknown as string;
}

// ============================================================================
// Internal
// ============================================================================

type RawPath = [rootLevelName: string, ...edges: [RowKey, string][]];

// JSON writes every control character as an escape, so none is in a path.
const encodePath = (raw: RawPath): LevelPath => JSON.stringify(raw) as unknown as LevelPath;

const decodePath = (path: LevelPath): RawPath => JSON.parse(path as unknown as string) as RawPath;
