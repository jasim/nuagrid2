// The model data source: the right answer to each effect, as a plain value, so
// that a session can be checked against it. It is the judge, so it holds the
// nodes as the host gave them and walks `childLevels` for a level: no node
// table, no arrangement, no sorting. It can be written: a commit changes the
// nodes when its answer arrives, so a fetch sent before that has read the old ones.

import { createFailure, type EffectResult, type EffectResultOf, type GridEffect } from "../src/core/effects";
import { LevelPath, type CommitOperation, type CommitResult, type RowNode } from "../src/core/shared";
import type { SourceAbilities } from "../src/core/transition";
import { READ_ONLY } from "./source-abilities";

/** The nodes of every level: those of `overrides` where it has the path, and elsewhere what the node above holds in `childLevels`, from `rootNodes` down. */
export type ModelSource = {
  readonly rootNodes: readonly RowNode[];
  /** What a test put at a path, by `LevelPath.serialize`; "fails" is a level that cannot be fetched. */
  readonly overrides: Readonly<Record<string, readonly RowNode[] | "fails">>;
  readonly abilities: SourceAbilities;
};

/** How a commit is answered. One that is "unclearButSaved" was made, and the answer to it was lost. */
export type CommitAnswer = "saved" | "refused" | "unclear" | "unclearButSaved";

/** `nodes` are the root's, with each level below in `childLevels` as `createInMemoryDataSource` reads them. */
export function createModelSource(nodes: readonly RowNode[], abilities: SourceAbilities = READ_ONLY): ModelSource {
  return { rootNodes: nodes, overrides: {}, abilities };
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
 */
export function resultOf(source: ModelSource, effect: GridEffect): EffectResult | null {
  switch (effect.kind) {
    case "outsideChanges":
      return null;
    case "fetch": {
      const { path } = effect;
      const nodes = nodesAt(source, path);
      return nodes === "fails"
        ? { kind: "rowsFetchFailed", error: new Error(`the model source fails at ${LevelPath.serialize(path)}`) }
        : { kind: "rowsFetched", nodes };
    }
    case "commit":
      return committed(source, effect, "saved").result;
  }
}

/**
 * What arrives of an effect that is out, and the source after it. `read` is what
 * `resultOf` gave when the effect was started, which is what a fetch brings. A
 * commit is made only now, and answered as `commitAnswer` says. With `fails` the
 * call failed, and nothing was saved.
 */
export function arrivalOf(
  source: ModelSource,
  effect: GridEffect,
  read: EffectResult,
  { fails = false, commitAnswer = "saved" }: { readonly fails?: boolean; readonly commitAnswer?: CommitAnswer },
): { readonly source: ModelSource; readonly result: EffectResult } {
  if (fails) return { source, result: createFailure(effect, new Error("the answer was made to fail")) };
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
    if (answer === "refused") return { status: "refused", reason: "too low" };
    if (answer === "unclear") return { status: "unclear", reason: "timed out" };
    const saved = savedNode(after, path, operation);
    if (!saved) return { status: "refused", reason: "no such row" };
    after = withNode(after, path, saved);
    return answer === "saved"
      ? { status: "saved", value: { values: saved.values } }
      : { status: "unclear", reason: "timed out" };
  });
  return { source: after, result: { kind: "commitAnswered", results } };
}

function savedNode(source: ModelSource, path: LevelPath, operation: CommitOperation): RowNode | undefined {
  if (operation.kind !== "set") throw new Error(`the model source cannot ${operation.kind} a row: no command does`);
  const nodes = nodesAt(source, path);
  const node = Array.isArray(nodes)
    ? (nodes as readonly RowNode[]).find((each) => each?.rowKey === operation.rowKey)
    : undefined;
  return (
    node && {
      ...node,
      values: { ...node.values, [operation.colId]: operation.value, saves: Number(node.values.saves ?? 0) + 1 },
    }
  );
}

/** A copy with `node` in place of the one with its key at `path`, wherever that level's nodes are held. */
function withNode(source: ModelSource, path: LevelPath, node: RowNode): ModelSource {
  const nodes = (nodesAt(source, path) as readonly RowNode[]).map((each) =>
    each.rowKey === node.rowKey ? node : each,
  );
  if (source.overrides[LevelPath.serialize(path)] !== undefined) return withNodes(source, path, nodes);
  const above = LevelPath.parent(path);
  if (above === null) return { ...source, rootNodes: nodes };
  const parentNode = (nodesAt(source, above.parentPath) as readonly RowNode[]).find(
    (each) => each.rowKey === above.parentRowKey,
  )!;
  return withNode(source, above.parentPath, {
    ...parentNode,
    childLevels: { ...parentNode.childLevels, [above.childLevelName]: nodes },
  });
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
