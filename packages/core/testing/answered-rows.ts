import type { FetchAnswer } from "../src/core/data-source";
import { createLevelRows, listedRows, replaceNodes, rowCount, rowsBetween } from "../src/core/level-rows";
import { rootPath, type TreeNode } from "../src/core/shared";

/** The rows in a data source's answer, read as a grid reads them. An answer itself is not for anyone else to read. */
export function answeredRows({ nodes }: FetchAnswer): readonly TreeNode[] {
  const made = replaceNodes(createLevelRows(rootPath("answered")), nodes);
  if (!made.ok) throw made.error;
  const listed = listedRows(made.rows);
  return rowsBetween(listed, 0, rowCount(listed)).map((row) => (row as { source: TreeNode }).source);
}
