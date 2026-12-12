/**
 * The kinds of row a level can emit. This runtime list is authoritative; the
 * type is derived from it, so adding a kind is one edit and every consumer
 * (tests, arbitraries, renderers) sees it.
 */
export const levelRowKinds = [
  "data",
  "rollup",
  "opening",
  "closing",
  "subtotal",
  "footer",
  "phantom",
  "group",
] as const;

export type LevelRowKind = (typeof levelRowKinds)[number];
