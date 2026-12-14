// Defines the addresses (`Topic`) that UI components can subscribe to, and the
// invalidation reports (`InvalidatedTopics`) that say which of those addresses
// may now produce a different projected value after a state update.
//
// Background:
// The grid keeps its state in one immutable object updated by a pure function.
// A rendered grid may have hundreds of mounted rows and cells, so components
// cannot re-render on every state update—each component watches only the narrow
// projection of state it displays.
//
// Where to use:
// - UI components and host code pass a `Topic<P>` when reading or subscribing
//   to a projection of grid state (for example, one cell's value and edit
//   state, or one level's list of row ids).
// - After each state update, `projections.invalidatedBy(state, changes)`
//   returns an `InvalidatedTopics` report, which the shell passes to
//   `TopicWatchers.notify()` to wake only matching subscribers.
//
// How it works:
// - `Topic<P>` is a tagged union naming one slice of the grid (grid-wide
//   status, cursor, a level's metadata/row order/selection, a single row, or a
//   single cell). The optional `_projection` type field lets TypeScript infer
//   the projected type `P` for a topic without adding any runtime overhead.
// - `InvalidatedTopics` records potentially affected topics grouped by level
//   and row. For broad updates (like sorting a level or replacing its rows),
//   it uses coarse flags (`all`, `everyRow`, `everyCell`, `cells: "all"`)
//   instead of listing every individual row or cell.
//
// Why it is designed this way:
// - Narrow topics prevent unnecessary re-renders: editing one cell does not
//   change the level's row order (`sequence`), and moving the cursor only
//   affects the old and new rows/cells.
// - Coarse flags keep state updates cheap: a sort or data refresh sets one flag
//   on the level rather than enumerating thousands of rows, letting the shell
//   check only the few dozen rows/cells that are actually mounted on screen.

import type { ColId, RowId } from "../core/shared";

export type LevelId = number;

export type Topic<P = unknown> = (
  | { readonly t: "grid" }
  | { readonly t: "levels" }
  | { readonly t: "cursor" }
  | { readonly t: "level"; readonly level: LevelId }
  | { readonly t: "sequence"; readonly level: LevelId }
  | { readonly t: "rows"; readonly level: LevelId }
  | { readonly t: "selection"; readonly level: LevelId }
  | { readonly t: "row"; readonly level: LevelId; readonly row: RowId }
  | { readonly t: "rowData"; readonly level: LevelId; readonly row: RowId }
  | {
      readonly t: "cell";
      readonly level: LevelId;
      readonly row: RowId;
      readonly col: ColId;
    }
) & { readonly _projection?: () => P };

export type RowTopicChanges = {
  readonly row: boolean;
  readonly rowData: boolean;
  readonly cells: "all" | ReadonlySet<ColId>;
};

export type LevelTopicChanges = {
  readonly all: boolean;
  readonly level: boolean;
  readonly sequence: boolean;
  readonly rows: boolean;
  readonly selection: boolean;
  readonly everyRow: boolean;
  readonly everyCell: boolean;
  readonly byRow: ReadonlyMap<RowId, RowTopicChanges>;
};

export type InvalidatedTopics = {
  readonly grid: boolean;
  readonly levels: boolean;
  readonly cursor: boolean;
  readonly byLevel: ReadonlyMap<LevelId, LevelTopicChanges>;
};

export function emptyInvalidatedTopics(): InvalidatedTopics {
  return {
    grid: false,
    levels: false,
    cursor: false,
    byLevel: new Map(),
  };
}
