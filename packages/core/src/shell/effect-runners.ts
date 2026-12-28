// Does the outside work the grid's state asks for, by calling the host's
// data source. The only code that does. What a data source throws, the shell catches.

import type { DataSource, FetchAnswer } from "../core/data-source";
import { createCommitFailure, type EffectResultOf } from "../core/effects";
import {
  describeValue,
  findProblemInNode,
  type CommitOperation,
  type CommitResult,
  type WriteAnswer,
} from "../core/shared";
import type { EffectRunners } from "./runtime-shell";

const nothingToCancel = () => {};

export function createDataSourceEffectRunners(dataSource: DataSource): EffectRunners {
  return {
    outsideChanges(_effect, emit) {
      return (
        dataSource.subscribeRowsChanged?.((change) => emit({ kind: "rowsChangedOutside", change })) ?? nothingToCancel
      );
    },

    fetch({ path, query, page }, emit) {
      const abort = new AbortController();
      let isOver = false;
      const onAnswer = ({ nodes, page: pageAnswer }: FetchAnswer) => {
        isOver = true;
        emit({ kind: "rowsFetched", nodes, page: pageAnswer });
      };
      const onFailure = (error: unknown) => {
        isOver = true;
        emit({ kind: "rowsFetchFailed", error });
      };
      const answer = dataSource.fetch({ path, query, page }, abort.signal);
      if (isPromise(answer)) void answer.then(onAnswer).then(undefined, onFailure);
      else onAnswer(answer);
      // Every fetch is cancelled once its result is in, when there is nothing left to abort.
      return () => {
        if (!isOver) abort.abort();
      };
    },

    commit({ path, operations }, emit) {
      const onAnswer = (results: readonly CommitResult[]) => emit(parseCommitAnswer(operations, results));
      // Without a `commit` no level can be written, so none is asked for (`abilitiesOf` in `grid-runtime.ts`).
      const answer = dataSource.commit!(path, operations);
      if (isPromise(answer))
        void answer.then(onAnswer).then(undefined, (error: unknown) => emit(createCommitFailure(operations, error)));
      else onAnswer(answer);
      return nothingToCancel;
    },
  };
}

/**
 * What the data source answered for `operations`. When it is not what `DataSource.commit`
 * promises, nobody can say which saves were made, so each is unclear, as when the
 * call throws, and `error` says what is wrong.
 */
function parseCommitAnswer(
  operations: readonly CommitOperation[],
  results: readonly CommitResult[],
): EffectResultOf["commit"] {
  const problem = findProblemInCommitAnswer(operations, results);
  if (problem === null) return { kind: "commitAnswered", results };
  const error = new Error(`commit: ${problem}`);
  return { ...createCommitFailure(operations, error), error };
}

/** Why `results`, which only its type says is one, is not a list of a `CommitResult` for each of `operations`. Null when it is. */
function findProblemInCommitAnswer(
  operations: readonly CommitOperation[],
  results: readonly CommitResult[],
): string | null {
  if (!Array.isArray(results)) return `expected a list of results, got ${describeValue(results)}`;
  if (results.length !== operations.length)
    return `expected ${operations.length} results, one for each change, got ${results.length}`;
  for (const [index, operation] of operations.entries()) {
    const { kind, value }: { readonly kind?: unknown; readonly value?: WriteAnswer } = results[index] ?? {};
    if (kind !== "saved" && kind !== "refused" && kind !== "unclear")
      return `the kind of result ${index} must be "saved", "refused" or "unclear", got ${describeValue(kind)}`;
    if (kind !== "saved" || operation.kind !== "insert") continue;
    if (!value?.node)
      return `result ${index} says that a new row is saved, and does not have the saved row, as \`node\``;
    const problem = findProblemInNode(value.node);
    if (problem !== null) return `the saved row of result ${index}${problem}`;
  }
  return null;
}

function isPromise<Value>(value: Value | Promise<Value>): value is Promise<Value> {
  return typeof (value as Promise<Value> | null | undefined)?.then === "function";
}
