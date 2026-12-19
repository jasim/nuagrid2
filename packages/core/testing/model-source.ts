// The model data source: the right answer to each effect, as a plain value, so
// that a session can be checked against it. It is the judge, so it holds the
// nodes as the host gave them and walks `childLevels` for a level: no node
// table, no arrangement, no sorting.

import type { EffectResult, GridEffect } from "../src/core/effects";
import { OpenLevels } from "../src/core/open-levels";
import { LevelPath, type RowNode } from "../src/core/shared";
import type { GridState } from "../src/core/transition";

/** The nodes of every level: those of `overrides` where it has the path, and elsewhere what the node above holds in `childLevels`, from `rootNodes` down. */
export type ModelSource = {
  readonly rootNodes: readonly RowNode[];
  /** What a test put at a path, by `LevelPath.serialize`; "fails" is a level that cannot be fetched. */
  readonly overrides: Readonly<Record<string, readonly RowNode[] | "fails">>;
};

/** `nodes` are the root's, with each level below in `childLevels` as `createInMemoryDataSource` reads them. */
export function createModelSource(nodes: readonly RowNode[]): ModelSource {
  return { rootNodes: nodes, overrides: {} };
}

/**
 * A copy that holds `nodes`, or fails, at `path`, whatever the node above holds
 * there. A level below is read from the `childLevels` of the new nodes, unless
 * it was itself put in place with `withNodes`: that stays, whatever is above it.
 */
export function withNodes(source: ModelSource, path: LevelPath, nodes: readonly RowNode[] | "fails"): ModelSource {
  return { ...source, overrides: { ...source.overrides, [LevelPath.serialize(path)]: nodes } };
}

/**
 * What the data source reports of `effect`, or null when it has nothing to say
 * yet: `outsideChanges` reports only when rows change.
 *
 * It takes `state` only because a fetch effect carries a level id and no path.
 * Arc 2 makes the effect carry what its runner needs, and the parameter goes.
 */
export function resultOf(source: ModelSource, state: GridState, effect: GridEffect): EffectResult | null {
  switch (effect.kind) {
    case "outsideChanges":
      return null;
    case "dataSourceLevel":
      return { kind: "dataSourceLevelReceived" };
    case "fetch": {
      // A state lists a fetch only for a level that is open.
      const { path } = OpenLevels.byId(state.openLevels, effect.levelId)!;
      const nodes = nodesAt(source, path);
      return nodes === "fails"
        ? { kind: "failed", error: new Error(`the model source fails at ${LevelPath.serialize(path)}`) }
        : { kind: "rowsFetched", nodes };
    }
  }
}

/** A level under a row that is not there has no rows. One under a level that fails, fails. */
function nodesAt(source: ModelSource, path: LevelPath): readonly RowNode[] | "fails" {
  const overridden = source.overrides[LevelPath.serialize(path)];
  if (overridden !== undefined) return overridden;
  const above = LevelPath.parent(path);
  if (above === null) return source.rootNodes;
  const parentNodes = nodesAt(source, above.parent);
  if (parentNodes === "fails") return "fails";
  // What a test put at a path may be rows the grid cannot show. A row is not there if its list is not a list.
  const parentNode = Array.isArray(parentNodes) ? parentNodes.find((node) => node?.rowKey === above.parentRowKey) : undefined;
  const held = parentNode?.childLevels?.[above.childLevelName];
  return held === undefined ? [] : Array.isArray(held) ? held : [held as RowNode];
}
