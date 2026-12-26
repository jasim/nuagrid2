import { isRowKey, type RowKey } from "./identity";
import { parent as parentOf, serialize as serializePath, type LevelPath } from "./level-path";
import type { RowNamespace } from "./row-kind";
import { map, type SomeRows } from "./some-rows";

// ============================================================================
// Types
// ============================================================================

declare const rowIdBrand: unique symbol;

/**
 * The full, stand-alone name of a row anywhere in the grid.
 *
 * The grid uses three related concepts to locate a row; `RowId` combines all
 * three into one opaque value:
 *
 * - `LevelPath` names a level in the data (e.g. root `"customers"`, or
 *   `"orders"` under a specific customer).
 * - `RowKey` names a row within its level (e.g. `"order-42"`). On its own it is
 *   not unique across levels, and a grid-generated group key can match a
 *   record's key.
 * - `RowNamespace` separates entity rows (`record`, `draft`, `computed-record`)
 *   from structural rows (`group`, `summary`, `chrome`) so group keys cannot
 *   collide with records, and an entity keeps the same `RowId` if its kind
 *   changes (`record` <-> `computed-record`). A new row that is saved gets
 *   another `RowId`, because the data source gives it another key.
 *
 * Two `RowId`s are equal if and only if their `LevelPath`, `RowNamespace`, and
 * `RowKey` all match, and a `RowId` stays stable for as long as the data has
 * the row. At runtime it is a canonical string primitive: equal ids compare
 * with `===` and can be used directly as `Map` or `Set` keys. Keep it opaque
 * outside this module—read its parts through `levelPath` and `rowKey`, and use
 * `serialize` only when a raw string is needed for React or the DOM.
 *
 * When you already know two nodes belong to the same level, compare their
 * `RowKey` directly—no `RowId` is needed.
 */
export type RowId = { readonly [rowIdBrand]: true };

// ============================================================================
// Constructors
// ============================================================================

/** Builds the `RowId` for a row with `rowKey` in `namespace` on the level at `path`. Throws if `rowKey` is not `isRowKey`. */
export function create(path: LevelPath, namespace: RowNamespace, rowKey: RowKey): RowId {
  if (!isRowKey(rowKey)) throw new Error("RowId.create: empty rowKey");
  return (CODE_BY_NAMESPACE[namespace] + rowKey + DIVIDER + serializePath(path)) as unknown as RowId;
}

/** Shorthand for `create(path, "entity", rowKey)` — used for `record`, `draft`, and `computed-record` rows. */
export function createForEntity(path: LevelPath, rowKey: RowKey): RowId {
  return create(path, "entity", rowKey);
}

/** `createForEntity` of each key of some rows of the level at `path`; "all" stays "all". Throws, as `create` does, for a key that is not `isRowKey`. */
export function createForEntities(path: LevelPath, rowKeys: SomeRows<RowKey>): SomeRows<RowId> {
  return map(rowKeys, (rowKey) => createForEntity(path, rowKey));
}

/**
 * The master row of the level at `path`: the row its details hang under, or
 * null for the root level. It is the entity row keyed by the path's last
 * `parentRowKey`, in the level above. The one statement of that rule: only
 * entity rows have details today, so it must change when group headers get
 * details (`docs/row-ontology.md`).
 */
export function masterOf(path: LevelPath): RowId | null {
  const above = parentOf(path);
  return above === null ? null : createForEntity(above.parentPath, above.parentRowKey);
}

// ============================================================================
// Reads
// ============================================================================

/** Returns the `LevelPath` of the level this row belongs to. */
export function levelPath(rowId: RowId): LevelPath {
  const id = serialize(rowId);
  return id.slice(id.lastIndexOf(DIVIDER) + 1) as unknown as LevelPath;
}

/** Returns the row's `RowKey` (its key within its level and namespace). */
export function rowKey(rowId: RowId): RowKey {
  const id = serialize(rowId);
  return id.slice(1, id.lastIndexOf(DIVIDER));
}

/** Returns the opaque string form for React `key` and DOM `data-*` attributes only; do not parse it. */
export function serialize(rowId: RowId): string {
  return rowId as unknown as string;
}

// ============================================================================
// Internal
// ============================================================================

// Encoding format: `<namespaceCode><rowKey><DIVIDER><serializedLevelPath>`
//
// - `<namespaceCode>` is always 1 character (`CODE_BY_NAMESPACE`), so `rowKey`
//   always starts at index 1.
// - `<serializedLevelPath>` is JSON-encoded (see `LevelPath`) and therefore
//   never contains raw control characters. That makes `lastIndexOf(DIVIDER)` a
//   safe boundary for the end of `rowKey`, even if `rowKey` itself contains
//   `DIVIDER`.
// - `DIVIDER` is ASCII Unit Separator (`\u001f`) rather than NUL (`\u0000`),
//   which HTML and CSS replace.
const DIVIDER = "\u001f";

/** Unique 1-character prefix for each `RowNamespace`. */
const CODE_BY_NAMESPACE: Readonly<Record<RowNamespace, string>> = {
  entity: "e",
  group: "g",
  summary: "s",
  chrome: "c",
};
