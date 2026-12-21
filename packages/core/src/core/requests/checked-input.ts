// The first stage of `transition`: an input is checked against the state, and
// becomes a checked input that holds references to what it acts on, or a
// refusal. It changes nothing.
//
// A reference is made from an id, here and nowhere else: each kind carries a
// mark of its own that is not exported, so no other code can write one, nor
// turn one kind into another. Holding one means the thing is in the state and
// can do what the reference's type says, so what performs a checked input
// needs no check of its own and cannot refuse. The references form a ladder,
// each adding one fact: a level that exists, a row it lists, a row that can
// expand its details.

import { effectFor, type EffectResult, type GridEffect } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { RowId, rowKindOf, type LevelPath } from "../shared";
import type { GridInput, GridState } from "../transition";
import type { GridCommand, GridRefusal } from "./commands";

// ============================================================================
// Types
// ============================================================================

/** What an input asks for, with what it acts on already checked. */
export type CheckedInput =
  | { readonly do: "setDetailsExpanded"; readonly row: ExpandableRow; readonly expanded: boolean }
  /** `level` null: every level. */
  | { readonly do: "setAllDetailsExpanded"; readonly level: ExistingLevel | null; readonly expanded: boolean }
  | { readonly do: "refetch"; readonly level: ExistingLevel }
  | { readonly do: "dispose" }
  /** The result of an effect the state still asks for. */
  | { readonly do: "result"; readonly effect: GridEffect; readonly result: EffectResult };

/**
 * What `parseInput` made of an input. One input is checked into one checked
 * input today; a list, because a key press will be checked into more than one.
 * A late result names an effect the state no longer asks for.
 */
export type ParsedInput =
  | { readonly kind: "checked"; readonly inputs: readonly CheckedInput[] }
  | { readonly kind: "refused"; readonly refusal: GridRefusal }
  | { readonly kind: "late" };

/** A level that is open. */
export type ExistingLevel = { readonly path: LevelPath; readonly [existingLevel]: true };

/** A row its level lists, which is open. The row's id says which level that is. */
type ListedRow = { readonly rowId: RowId; readonly [listedRow]: true };

/** A listed row whose detail levels can be shown or hidden. */
export type ExpandableRow = ListedRow & { readonly expands: "details"; readonly [expandableRow]: true };

// ============================================================================
// Reads
// ============================================================================

/** `input` checked against `state`, or why it is refused or late. */
export function parseInput(state: GridState, input: GridInput): ParsedInput {
  if (input.kind === "result") {
    // An effect the state no longer asks for has nothing to say: its level has
    // closed, another fetch took its place, or the grid has ended.
    const effect = effectFor(state.effects, input.ticket);
    return effect ? checkedAs({ do: "result", effect, result: input.result }) : LATE;
  }
  if (state.life === "disposed") return refuse("disposed");

  const { command } = input;
  switch (command.do) {
    case "dispose":
      return checkedAs({ do: "dispose" });
    case "refetch": {
      const level = existingLevelOf(state, command.path);
      return level ? checkedAs({ do: "refetch", level }) : refuse("noSuchLevel");
    }
    case "setDetailsExpanded":
      return parseSetDetailsExpanded(state, command);
    case "setAllDetailsExpanded": {
      const { path, expanded } = command;
      if (path === null) return checkedAs({ do: "setAllDetailsExpanded", level: null, expanded });
      const level = existingLevelOf(state, path);
      return level ? checkedAs({ do: "setAllDetailsExpanded", level, expanded }) : refuse("noSuchLevel");
    }
  }
}

// ============================================================================
// Internal
// ============================================================================

// The mark of each kind of reference. None is exported.
const existingLevel: unique symbol = Symbol("existingLevel");
const listedRow: unique symbol = Symbol("listedRow");
const expandableRow: unique symbol = Symbol("expandableRow");

const LATE: ParsedInput = { kind: "late" };

function parseSetDetailsExpanded(
  state: GridState,
  { rowId, expanded }: Extract<GridCommand, { do: "setDetailsExpanded" }>,
): ParsedInput {
  const level = existingLevelOf(state, RowId.levelPath(rowId));
  if (!level) return refuse("noSuchLevel");
  const node = ListedRows.nodeById(state.rowsByLevel.get(level.path)!, rowId);
  if (!node) return refuse("noSuchRow");
  const listed: ListedRow = { rowId, [listedRow]: true };
  if (!OpenLevels.canExpandDetails(state.openLevels, level.path, rowKindOf(node))) return refuse("notExpandable");
  return checkedAs({ do: "setDetailsExpanded", row: { ...listed, expands: "details", [expandableRow]: true }, expanded });
}

function existingLevelOf(state: GridState, path: LevelPath): ExistingLevel | undefined {
  return OpenLevels.isOpen(state.openLevels, path) ? { path, [existingLevel]: true } : undefined;
}

function checkedAs(input: CheckedInput): ParsedInput {
  return { kind: "checked", inputs: [input] };
}

function refuse(why: GridRefusal["why"]): ParsedInput {
  return { kind: "refused", refusal: { why } };
}
