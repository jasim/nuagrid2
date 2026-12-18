import type { RowKey } from "./identity";
import type { LevelPath } from "./level-path";
import type { RowNamespace } from "./row-kind";

// ============================================================================
// Types
// ============================================================================

declare const rowIdBrand: unique symbol;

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
  if (rowKey === "") throw new Error("createRowId: empty rowKey");
  return JSON.stringify([path, namespace, rowKey]) as unknown as RowId;
}

/** The id of a record, a draft or a computed record, which share the "entity" namespace. */
export function createEntityRowId(path: LevelPath, rowKey: RowKey): RowId {
  return create(path, "entity", rowKey);
}

// ============================================================================
// Reads
// ============================================================================

/** The path of the level the row is on. */
export function rowPath(rowId: RowId): LevelPath {
  return decodeRowId(rowId)[0];
}

/** Which namespace the row's key is in. */
export function rowNamespace(rowId: RowId): RowNamespace {
  return decodeRowId(rowId)[1];
}

/** The row's key, which no other row of its level has. */
export function rowKey(rowId: RowId): RowKey {
  // Every read of a row or a cell starts here, and to parse the id would be most of its cost.
  const id = rowId as unknown as string;
  // A quote within a string is escaped, so `","` stands only between two strings, or, for a key that
  // ends in a comma, across the closing quote. A key is never empty, so the search starts before that.
  const key = id.slice(id.lastIndexOf('","', id.length - 6) + 3, -2);
  return key.includes("\\") ? decodeRowId(rowId)[2] : key;
}

/** Opaque string for React `key` and DOM `data-*` attributes only. */
export function serialize(rowId: RowId): string {
  return rowId as unknown as string;
}

// ============================================================================
// Internal
// ============================================================================

type RawRowId = [path: LevelPath, namespace: RowNamespace, rowKey: RowKey];

const decodeRowId = (rowId: RowId): RawRowId =>
  JSON.parse(rowId as unknown as string) as RawRowId;
