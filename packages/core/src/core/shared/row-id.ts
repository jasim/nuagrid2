import type { RowKey } from "./identity";
import { serialize as serializePath, type LevelPath } from "./level-path";
import type { RowNamespace } from "./row-kind";

// ============================================================================
// Types
// ============================================================================

declare const rowIdBrand: unique symbol;

/**
 * Names one row of the grid: its key, the namespace the key is in, and the
 * path of its level. Two ids are equal exactly when all three are, so an id
 * stands alone, and is the same for as long as the data has the row.
 *
 * The key comes first, so an id reads as the row it names, and its key is
 * one slice of it. To compare two nodes of the same level, compare their
 * `rowKey`: no id is needed.
 */
export type RowId = { readonly [rowIdBrand]: true };

// ============================================================================
// Constructors
// ============================================================================

/** The id of the row with `rowKey` in `namespace`, on the level at `path`. Throws for an empty key. */
export function create(
  path: LevelPath,
  namespace: RowNamespace,
  rowKey: RowKey,
): RowId {
  if (rowKey === "") throw new Error("RowId.create: empty rowKey");
  return (CODE_BY_NAMESPACE[namespace] + rowKey + DIVIDER + serializePath(path)) as unknown as RowId;
}

/** The id of a record, a draft or a computed record, which share the "entity" namespace. */
export function createForEntity(path: LevelPath, rowKey: RowKey): RowId {
  return create(path, "entity", rowKey);
}

// ============================================================================
// Reads
// ============================================================================

/** The path of the level the row is on. */
export function levelPath(rowId: RowId): LevelPath {
  const id = serialize(rowId);
  return id.slice(id.lastIndexOf(DIVIDER) + 1) as unknown as LevelPath;
}

/** The row's key, which no other row of its level has, whatever its kind. */
export function rowKey(rowId: RowId): RowKey {
  const id = serialize(rowId);
  return id.slice(1, id.lastIndexOf(DIVIDER));
}

/** Opaque string for React `key` and DOM `data-*` attributes only. */
export function serialize(rowId: RowId): string {
  return rowId as unknown as string;
}

// ============================================================================
// Internal
// ============================================================================

// An id is the namespace's code, the key, the divider and the path, joined.
// A serialized path never holds a control character (see `LevelPath`), so
// the last divider of an id ends the key, whatever the key holds. The
// divider is the unit separator and not NUL, which HTML and CSS replace.
const DIVIDER = "\u001f";

/** One character for each namespace, and no two the same. */
const CODE_BY_NAMESPACE: Readonly<Record<RowNamespace, string>> = {
  entity: "e",
  group: "g",
  summary: "s",
  chrome: "c",
};
