import type { LevelPath } from "./level-path";
import type { RowId } from "./row-id";

export type ColId = string;
export type RowKey = string;
export type Coord = { readonly rowId: RowId; readonly colId: ColId };
/** A cell of the level at `path`. */
export type CellAddress = {
  readonly path: LevelPath;
  readonly rowId: RowId;
  readonly colId: ColId;
};
