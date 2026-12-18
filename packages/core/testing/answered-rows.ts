import type { FetchAnswer } from "../src/core/data-source";
import { ListedRows } from "../src/core/listed-rows";
import { rootPath, type TreeNode } from "../src/core/shared";

/** The rows in a data source's answer, read as a grid reads them. An answer itself is not for anyone else to read. */
export function answeredRows({ nodes }: FetchAnswer): readonly TreeNode[] {
  const made = ListedRows.replaceNodes(ListedRows.create(rootPath("answered")), nodes);
  if (!made.ok) throw made.error;
  return ListedRows.between(made.rows, 0, ListedRows.count(made.rows)).map((row) => (row as { source: TreeNode }).source);
}
