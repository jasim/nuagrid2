// Builds the `commit` of a data source whose server can only save one change in a request.
//
//   commit: commitEach(async (path, operation) => {
//     await saveOrder(operation);
//     return { kind: "saved" };
//   })
//
// The grid gives `commit` every waiting write of a level at once and wants one
// result for each, in the same order. Were one save to throw out of a `commit`
// written by hand, the grid could not know which writes had been saved by then,
// and would mark all of them `"unclear"`.

import type { CommitOperation, CommitResult, LevelPath } from "../shared";
import type { DataSource } from "./types";

/**
 * Returns a `commit` that saves the operations of a level with `saveOperation`, one
 * after another and in order.
 *
 * `saveOperation` answers `"refused"` for a change that the server turned down. When
 * it throws or rejects, that change alone is `"unclear"`, with the error as the
 * reason, and the ones after it are still saved.
 *
 * A paste of 200 cells is 200 requests, and the grid sends no other commit until
 * the last one is answered. If the server can save many changes in one request,
 * write `commit` without this function.
 */
export function commitEach(
  saveOperation: (path: LevelPath, operation: CommitOperation) => CommitResult | Promise<CommitResult>,
): NonNullable<DataSource["commit"]> {
  return async (path, operations) => {
    const results: CommitResult[] = [];
    for (const operation of operations) {
      try {
        results.push(await saveOperation(path, operation));
      } catch (error) {
        results.push({ kind: "unclear", reason: error });
      }
    }
    return results;
  };
}
