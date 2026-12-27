// Opaque, value-comparable path (`LevelPath`) addressing any root or nested
// detail level in a grid. At runtime it is a canonical JSON string, so equal
// paths compare with `===` and work directly as `Map`/`PersistentMap` keys.

import { isRowKey, type RowKey } from "./identity";

// ============================================================================
// Types
// ============================================================================

declare const levelPathBrand: unique symbol;

/**
 * Branded path naming a level from the root down through each `(parentRowKey,
 * childLevelName)` edge. Construct and inspect only through `LevelPath`
 * functions.
 */
export type LevelPath = { readonly [levelPathBrand]: true };

/** Single parent-to-child step in a `LevelPath`. */
export type PathEdge = { readonly rowKey: RowKey; readonly levelName: string };

// ============================================================================
// Constructors
// ============================================================================

/** Builds the `LevelPath` for the root level named `rootLevelName`. */
export function root(rootLevelName: string): LevelPath {
  return encodePath([rootLevelName]);
}

/** Builds the `LevelPath` for child level `childLevelName` under `parentRowKey` in `parentPath`. Throws if `parentRowKey` fails `isRowKey`. */
export function child(parentPath: LevelPath, parentRowKey: RowKey, childLevelName: string): LevelPath {
  if (!isRowKey(parentRowKey)) throw new Error("LevelPath.child: empty rowKey");
  return encodePath([...decodePath(parentPath), [parentRowKey, childLevelName]]);
}

// ============================================================================
// Reads
// ============================================================================

/** Returns the schema level name of `path`. */
export function levelName(path: LevelPath): string {
  const [root, ...edges] = decodePath(path);
  return edges.length === 0 ? root : edges[edges.length - 1][1];
}

/** Returns the nesting depth of `path` (`0` for the root level). */
export function depth(path: LevelPath): number {
  return decodePath(path).length - 1;
}

/** Returns `{ parentPath, parentRowKey, childLevelName }` for a child level, or `null` for the root level. */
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

/** Returns the ordered list of `PathEdge` steps from the root down to `path` (empty for the root). */
export function edges(path: LevelPath): readonly PathEdge[] {
  const [, ...edges] = decodePath(path);
  return edges.map(([rowKey, levelName]) => ({ rowKey, levelName }));
}

/**
 * Returns the opaque string form of `path` for React `key` and DOM `data-*`
 * attributes only. Because it is JSON-encoded, it never contains raw control
 * characters (which `RowId` relies on for its delimiter).
 */
export function serialize(path: LevelPath): string {
  return path as unknown as string;
}

// ============================================================================
// Internal
// ============================================================================

type RawPath = [rootLevelName: string, ...edges: [RowKey, string][]];

// JSON escapes all control characters, guaranteeing no raw `\u001f` appears inside a serialized path.
const encodePath = (raw: RawPath): LevelPath => JSON.stringify(raw) as unknown as LevelPath;

const decodePath = (path: LevelPath): RawPath => JSON.parse(path as unknown as string) as RawPath;
