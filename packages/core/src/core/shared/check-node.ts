// Runtime validation for untrusted `RowNode` input returned by a data source
// (for example JSON from a server). Checks only the node itself and does not
// inspect entries inside `childLevels`, because each level is fetched separately.

import { isDraftKey, isRowKey, type RowKey } from "./identity";
import { ROW_NODE_KINDS } from "./level-row";

// ============================================================================
// Reads
// ============================================================================

/**
 * Validates `node` as a `RowNode`, returning `null` if valid or a message
 * suffix describing the problem (formatted to follow a location prefix such as
 * `"rows[0]"`). Checks that `node` is a plain object with a non-empty string
 * `rowKey` outside the reserved draft prefix, an optional valid `kind`, an
 * optional non-negative integer `depth`, optional booleans `canExpandDetails` and
 * `isListedOnlyForSearchResultDescendant`, a plain-object `values`, a `group` with string `label` and number `count` when
 * `kind === "group-header"`, and an optional plain-object `childLevels`.
 */
export function findProblemInNode(node: unknown): string | null {
  if (!isPlainObject(node)) return `: expected a row, got ${describeValue(node)}`;
  const { rowKey, kind, depth, canExpandDetails, isListedOnlyForSearchResultDescendant, values, group, childLevels } =
    node;
  if (!isRowKey(rowKey)) {
    return `: rowKey must be a non-empty string, got ${describeValue(rowKey)}`;
  }
  if (isDraftKey(rowKey)) {
    return `${formatRowKey(rowKey)}: the grid keeps keys of this form for rows that are not saved`;
  }
  if (kind !== undefined && !(ROW_NODE_KINDS as readonly unknown[]).includes(kind)) {
    return `${formatRowKey(rowKey)}: unknown kind ${describeValue(kind)}`;
  }
  if (depth !== undefined && !(typeof depth === "number" && Number.isInteger(depth) && depth >= 0)) {
    return `${formatRowKey(rowKey)}: depth must be a whole number from 0, got ${describeValue(depth)}`;
  }
  if (canExpandDetails !== undefined && typeof canExpandDetails !== "boolean") {
    return `${formatRowKey(rowKey)}: canExpandDetails must be true or false, got ${describeValue(canExpandDetails)}`;
  }
  if (
    isListedOnlyForSearchResultDescendant !== undefined &&
    typeof isListedOnlyForSearchResultDescendant !== "boolean"
  ) {
    return `${formatRowKey(rowKey)}: isListedOnlyForSearchResultDescendant must be true or false, got ${describeValue(isListedOnlyForSearchResultDescendant)}`;
  }
  if (!isPlainObject(values)) return `${formatRowKey(rowKey)}: values must be an object, got ${describeValue(values)}`;
  if (kind === "group-header" && !isGroupRowFacts(group)) {
    return `${formatRowKey(rowKey)}: a group-header must have a group with a label and a count, got ${describeValue(group)}`;
  }
  if (childLevels !== undefined && !isPlainObject(childLevels)) {
    return `${formatRowKey(rowKey)}: childLevels must be an object with a list for each child level, got ${describeValue(childLevels)}`;
  }
  return null;
}

/** Formats `rowKey` as ` (rowKey "...")` for validation error messages. */
export function formatRowKey(rowKey: RowKey): string {
  return ` (rowKey ${JSON.stringify(rowKey)})`;
}

/** Formats an unexpected runtime value for validation error messages. */
export function describeValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "a list";
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  return value === undefined ? "nothing" : `a value of type ${typeof value}`;
}

// ============================================================================
// Internal
// ============================================================================

/** Validates the `group` fields the grid renders on a `"group-header"` row (`label` and `count`). */
function isGroupRowFacts(group: unknown): boolean {
  return isPlainObject(group) && typeof group.label === "string" && typeof group.count === "number";
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
