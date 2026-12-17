/**
 * The structural kinds of row a grid level can display. This runtime list is
 * authoritative; `RowKind` is derived from it so adding or changing a kind is
 * caught at compile time across every total mapping (capabilities, namespaces,
 * tests, renderers).
 *
 * Domain-specific flavors (such as opening/closing balances, subtotals, or
 * budget baselines) belong on `variant?: string`, not in `RowKind`.
 *
 * Kinds are in kebab-case, where other literals of the core are in camelCase,
 * because a renderer writes one to the DOM as it is: `data-row-kind`.
 */
export const ROW_KINDS = [
  "record",
  "draft",
  "computed-record",
  "group-header",
  "summary",
  "chrome",
] as const;

export type RowKind = (typeof ROW_KINDS)[number];

/**
 * Row identity namespaces within a level.
 *
 * All Tier 1 entity kinds (`record`, `draft`, `computed-record`) share the
 * `"entity"` namespace so an entity can transition `record <-> computed-record`
 * or `draft -> record` without changing its `RowId`. Separating `"entity"`,
 * `"group"`, `"summary"`, and `"chrome"` prevents key collisions between
 * domain records and structural rows.
 */
export const ROW_NAMESPACES = [
  "entity",
  "group",
  "summary",
  "chrome",
] as const;

export type RowNamespace = (typeof ROW_NAMESPACES)[number];

const NAMESPACE_BY_KIND: Readonly<Record<RowKind, RowNamespace>> = {
  record: "entity",
  draft: "entity",
  "computed-record": "entity",
  "group-header": "group",
  summary: "summary",
  chrome: "chrome",
};

/**
 * Total mapping from `RowKind` to its identity `RowNamespace`.
 */
export function namespaceFor(kind: RowKind): RowNamespace {
  if (!Object.hasOwn(NAMESPACE_BY_KIND, kind)) {
    throw new Error(`namespaceFor: unhandled kind ${String(kind)}`);
  }
  return NAMESPACE_BY_KIND[kind];
}
