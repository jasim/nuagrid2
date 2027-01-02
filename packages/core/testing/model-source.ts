// The model data source: the right answer to each effect, as a plain value, so
// that a session can be checked against it. It is the judge, so it holds the
// nodes as the host gave them and walks `childLevels` for a level: no node
// table, no arrangement, no sorting. It can be written: a commit changes the
// nodes when its answer arrives, so a fetch sent before that has read the old ones.
// It understands two fields of a query, both of this source alone: `leavesOut`, the key
// of a row that is left out, as a filter would, and `pageSize`, without which its
// answers have no page.

import { createFailure, type EffectResult, type EffectResultOf, type GridEffect } from "../src/core/effects";
import {
  LevelPath,
  type CommitOperation,
  type CommitResult,
  type Query,
  type RowKey,
  type RowNode,
  type WriteAnswer,
} from "../src/core/shared";
import type { SourceAbilities } from "../src/core/transition";
import { READ_ONLY } from "./source-abilities";

/** The nodes of every level: those of `overrides` where it has the path, and elsewhere what the node above holds in `childLevels`, from `rootNodes` down. */
export type ModelSource = {
  readonly rootNodes: readonly RowNode[];
  /** What a test put at a path, by `LevelPath.serialize`; "fails" is a level that cannot be fetched. */
  readonly overrides: Readonly<Record<string, readonly RowNode[] | "fails">>;
  readonly abilities: SourceAbilities;
  /** The number in the key of the next new row it saves. It keys them itself, as a data source must. */
  readonly nextRowNumber: number;
};

/** What this source reads in a query. */
export type ModelQuery = { readonly leavesOut?: RowKey; readonly pageSize?: number };

/** How a commit is answered. One that is "unclearButSaved" was made, and the answer to it was lost. */
export type CommitAnswer = "saved" | "refused" | "unclear" | "unclearButSaved";

/** `nodes` are the root's, with each level below in `childLevels` as `createInMemoryDataSource` reads them. */
export function createModelSource(nodes: readonly RowNode[], abilities: SourceAbilities = READ_ONLY): ModelSource {
  return { rootNodes: nodes, overrides: {}, abilities, nextRowNumber: 1 };
}

/**
 * A copy that holds `nodes`, or fails, at `path`, whatever the node above holds
 * there. A level below is read from the `childLevels` of the new nodes, unless
 * it was itself put in place with `putNodes`: that stays, whatever is above it.
 */
export function putNodes(source: ModelSource, path: LevelPath, nodes: readonly RowNode[] | "fails"): ModelSource {
  return { ...source, overrides: { ...source.overrides, [LevelPath.serialize(path)]: nodes } };
}

/**
 * What the data source reports of `effect`, or null when it has nothing to say
 * yet: `outsideChanges` reports only when rows change.
 */
export function resultOf(source: ModelSource, effect: GridEffect): EffectResult | null {
  switch (effect.kind) {
    case "outsideChanges":
      return null;
    case "fetch": {
      const { path, query, page } = effect;
      const nodes = nodesAt(source, path);
      if (nodes === "fails")
        return { kind: "rowsFetchFailed", error: new Error(`the model source fails at ${LevelPath.serialize(path)}`) };
      const matching = matchingNodes(nodes, query);
      const { pageSize } = query as ModelQuery;
      if (pageSize === undefined || !Array.isArray(nodes)) return { kind: "rowsFetched", nodes: matching };
      const isLast = page.number * pageSize >= matching.length;
      const nodesOfPage = matching.slice((page.number - 1) * pageSize, page.number * pageSize);
      return { kind: "rowsFetched", nodes: nodesOfPage, page: { number: page.number, isLast } };
    }
    case "commit":
      return committed(source, effect, "saved").result;
  }
}

/**
 * What arrives of an effect that is out, and the source after it. `read` is what
 * `resultOf` gave when the effect was started, which is what a fetch brings. A
 * commit is made only now, and answered as `commitAnswer` says. With `isFailure` the
 * call failed, and nothing was saved.
 */
export function answerEffect(
  source: ModelSource,
  effect: GridEffect,
  read: EffectResult,
  { isFailure = false, commitAnswer = "saved" }: { readonly isFailure?: boolean; readonly commitAnswer?: CommitAnswer },
): { readonly source: ModelSource; readonly result: EffectResult } {
  if (isFailure) return { source, result: createFailure(effect, new Error("the answer was made to fail")) };
  return effect.kind === "commit" ? committed(source, effect, commitAnswer) : { source, result: read };
}

/** A saved row counts its saves in `saves`, as a server changes more than it was asked to. Its answer has every value. */
function committed(
  source: ModelSource,
  { path, operations }: Extract<GridEffect, { kind: "commit" }>,
  answer: CommitAnswer,
): { readonly source: ModelSource; readonly result: EffectResultOf["commit"] } {
  let after = source;
  const results = operations.map((operation): CommitResult => {
    if (answer === "refused") return { kind: "refused", reason: "too low" };
    if (answer === "unclear") return { kind: "unclear", reason: "timed out" };
    const saved = savedTo(after, path, operation);
    if (!saved) return { kind: "refused", reason: "no such row" };
    after = saved.source;
    return answer === "saved" ? { kind: "saved", value: saved.value } : { kind: "unclear", reason: "timed out" };
  });
  return { source: after, result: { kind: "commitAnswered", results } };
}

/** The source once it has done `operation`, and what it answers; undefined when there is no such row, or for a new row no such level. A new row is the last of its level, except that a total, with the static row above it, stays below it. */
function savedTo(
  source: ModelSource,
  path: LevelPath,
  operation: CommitOperation,
): { readonly source: ModelSource; readonly value: WriteAnswer } | undefined {
  const held = nodesAt(source, path);
  if (!Array.isArray(held)) return undefined;
  const nodes = held as readonly RowNode[];
  if (operation.kind === "insert") {
    if (!isLevelThere(source, path)) return undefined;
    const node: RowNode = {
      rowKey: `saved-${source.nextRowNumber}`,
      levelName: LevelPath.levelName(path),
      values: { ...operation.values, saves: 1 },
    };
    const counted = { ...source, nextRowNumber: source.nextRowNumber + 1 };
    const canEndLevel = ({ kind }: RowNode) => kind === "summary" || kind === "static";
    const ending = nodes.filter((_, index) => nodes.slice(index).every(canEndLevel));
    const others = nodes.slice(0, nodes.length - ending.length);
    return { source: saveNodes(counted, path, [...others, node, ...ending]), value: { node } };
  }

  const node = nodes.find((each) => each?.rowKey === operation.rowKey);
  if (!node) return undefined;
  const others = (saved: readonly RowNode[]) => nodes.flatMap((each) => (each === node ? saved : [each]));
  if (operation.kind === "remove") return { source: saveNodes(source, path, others([])), value: {} };
  const values = { ...node.values, [operation.colId]: operation.value, saves: Number(node.values.saves ?? 0) + 1 };
  return { source: saveNodes(source, path, others([{ ...node, values }])), value: { values } };
}

/** Whether the level at `path` is the root's or under a row that the source has. */
function isLevelThere(source: ModelSource, path: LevelPath): boolean {
  const above = LevelPath.parent(path);
  if (above === null) return true;
  const parentNodes = nodesAt(source, above.parentPath);
  return Array.isArray(parentNodes) && parentNodes.some((each) => each?.rowKey === above.parentRowKey);
}

/** A copy with `nodes` at `path`, wherever that level's nodes are held. */
function saveNodes(source: ModelSource, path: LevelPath, nodes: readonly RowNode[]): ModelSource {
  if (source.overrides[LevelPath.serialize(path)] !== undefined) return putNodes(source, path, nodes);
  const above = LevelPath.parent(path);
  if (above === null) return { ...source, rootNodes: nodes };
  const parentNodes = nodesAt(source, above.parentPath) as readonly RowNode[];
  return saveNodes(
    source,
    above.parentPath,
    parentNodes.map((each) =>
      each.rowKey === above.parentRowKey
        ? { ...each, childLevels: { ...each.childLevels, [above.childLevelName]: nodes } }
        : each,
    ),
  );
}

/** The rows of `nodes` that `query` does not leave out, on every page. What is not a list is given back as it is. */
export function matchingNodes(nodes: readonly RowNode[], query: Query): readonly RowNode[] {
  const { leavesOut } = query as ModelQuery;
  if (leavesOut === undefined || !Array.isArray(nodes)) return nodes;
  return nodes.filter((node) => node?.rowKey !== leavesOut);
}

/** A level under a row that is not there has no rows. One under a level that fails, fails. */
export function nodesAt(source: ModelSource, path: LevelPath): readonly RowNode[] | "fails" {
  const overridden = source.overrides[LevelPath.serialize(path)];
  if (overridden !== undefined) return overridden;
  const above = LevelPath.parent(path);
  if (above === null) return source.rootNodes;
  const parentNodes = nodesAt(source, above.parentPath);
  if (parentNodes === "fails") return "fails";
  // What a test put at a path may be rows the grid cannot show. A row is not there if its list is not a list.
  const parentNode = Array.isArray(parentNodes)
    ? parentNodes.find((node) => node?.rowKey === above.parentRowKey)
    : undefined;
  const held = parentNode?.childLevels?.[above.childLevelName];
  return held === undefined ? [] : Array.isArray(held) ? held : [held as RowNode];
}
