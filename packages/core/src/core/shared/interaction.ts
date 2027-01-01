// What the user's presses and keys work on in a grid, and how much they can select at once.
//
// The host chooses these when it creates the grid, and they stay until it is disposed.
// They are not in the schema, because one schema can be a table that is edited on one
// screen and a list to pick rows from on another. What belongs to the rows of one level,
// such as whether they can be selected and what opens them, is in the schema.

// ============================================================================
// Types
// ============================================================================

/** What the user's presses and keys work on, for every level of the grid. */
export type Interaction = CellInteraction | RowInteraction;

/** What the host chooses of an `Interaction`. Only a grid of cells has a `cellSelection` to choose. */
export type InteractionOptions =
  Partial<CellInteraction> | (Pick<RowInteraction, "interactionMode"> & Partial<RowInteraction>);

type CellInteraction = RowSelectionLimit & {
  /** The cursor is on a cell, which can be edited. This is the default. */
  readonly interactionMode: "cell";
  /**
   * Whether the user can highlight a range of cells. With `"single"` there is the
   * cursor's cell alone, and Shift changes nothing about a press or a key that moves the
   * cursor. Default: `"range"`.
   */
  readonly cellSelection: "single" | "range";
};

type RowInteraction = RowSelectionLimit & {
  /**
   * The cursor is always on a whole row and never on a cell, so no cell can be edited or be
   * in a range, and a press or a key that moves the cursor selects the row that it comes to.
   * That is for a list to pick rows from.
   */
  readonly interactionMode: "row";
};

type RowSelectionLimit = {
  /**
   * How many rows can be selected at once, in all levels together. With `"single"` a row
   * that is selected takes the place of the one before. Which levels have rows that can be
   * selected is in their options (`areRowsSelectable`). Default: `"multiple"`.
   */
  readonly rowSelection: "single" | "multiple";
};

// ============================================================================
// Constructors
// ============================================================================

/** Builds the interaction that a host chose, with the defaults where it chose nothing. */
export function createInteraction(options: InteractionOptions = {}): Interaction {
  const { rowSelection = "multiple" } = options;
  if (options.interactionMode === "row") return { interactionMode: "row", rowSelection };
  return { interactionMode: "cell", rowSelection, cellSelection: options.cellSelection ?? "range" };
}

// ============================================================================
// Reads
// ============================================================================

/** Returns whether the user can highlight a range of cells, which is never so in a grid of whole rows. */
export function canHighlightCellRange(interaction: Interaction): boolean {
  return interaction.interactionMode === "cell" && interaction.cellSelection === "range";
}
