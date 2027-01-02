// Structural row kinds (`RowKind`) and the identity namespace (`RowNamespace`)
// each kind belongs to. What a kind can do is in `capabilities.ts`.

// ============================================================================
// Types
// ============================================================================

/**
 * Authoritative runtime list of structural row kinds a level can display.
 * `RowKind` is derived from this tuple so adding or changing a kind is checked
 * at compile time across total mappings (`capabilities`, `namespaceFor`,
 * renderers, and tests). Domain-specific flavors belong on `variant?: string`
 * rather than `RowKind`. Names use kebab-case because renderers write them
 * directly to `data-row-kind`.
 */
export const ROW_KINDS = ["record", "draft", "computed-record", "group-header", "summary", "static"] as const;

export type RowKind = (typeof ROW_KINDS)[number];

/**
 * Row identity namespaces within a level.
 *
 * All Tier 1 entity kinds (`record`, `draft`, `computed-record`) share the
 * `"entity"` namespace so an entity can transition `record <-> computed-record`
 * without changing its `RowId`. Separating `"entity"`,
 * `"group"`, `"summary"`, and `"static"` prevents key collisions between
 * domain records and structural rows.
 */
export const ROW_NAMESPACES = ["entity", "group", "summary", "static"] as const;

export type RowNamespace = (typeof ROW_NAMESPACES)[number];

// ============================================================================
// Reads
// ============================================================================

/**
 * Total mapping from `RowKind` to its identity `RowNamespace`.
 */
export function namespaceFor(kind: RowKind): RowNamespace {
  if (!Object.hasOwn(NAMESPACE_BY_KIND, kind)) {
    throw new Error(`namespaceFor: unhandled kind ${String(kind)}`);
  }
  return NAMESPACE_BY_KIND[kind];
}

// ============================================================================
// Internal
// ============================================================================

const NAMESPACE_BY_KIND: Readonly<Record<RowKind, RowNamespace>> = {
  record: "entity",
  draft: "entity",
  "computed-record": "entity",
  "group-header": "group",
  summary: "summary",
  static: "static",
};
