// Where the user is in the grid, and the edit that is open there. Nothing
// moves the cursor yet: it is always at "none".

import type { ColId } from "./identity";
import type { RowId } from "./row-id";
import type { LevelId } from "./level";
import type { CellEditorStart } from "./schema";

export type CellEdit = {
  readonly id: number;
  readonly start: CellEditorStart;
};

export type CursorState =
  | { readonly at: "none" }
  | { readonly at: "row"; readonly levelId: LevelId; readonly rowId: RowId }
  | {
      readonly at: "cell";
      readonly levelId: LevelId;
      readonly rowId: RowId;
      readonly colId: ColId;
      readonly edit: CellEdit | null;
    };
