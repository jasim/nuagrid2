import type { FetchAnswer } from "../src/core/data-source";
import { ListedRows } from "../src/core/listed-rows";
import { LevelPath, type RowNode } from "../src/core/shared";

/** The rows in a data source's answer, read as a grid reads them. An answer itself is not for anyone else to read. */
export function answeredNodes({ nodes }: FetchAnswer): readonly RowNode[] {
  const unloaded = ListedRows.create(LevelPath.root("answered"));
  const made = ListedRows.replaceNodes(unloaded, { query: {}, page: { number: 1 } }, { nodes }, [], "every", null);
  if (!made.ok) throw made.error;
  return ListedRows.between(made.rows, 0, ListedRows.count(made.rows)).map(
    (row) => (row as { source: RowNode }).source,
  );
}
