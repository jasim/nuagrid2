// Whether the grid can show what a host gave as a row. It comes from outside the
// type system as often as not (a server's JSON, an `any`), so it is read as
// `unknown`. Nothing under a row is read here: each level is fetched alone.

import { isDraftKey, isRowKey, type RowKey } from "./identity";
import { ROW_NODE_KINDS } from "./level-row";

/** Why `node` is not a `RowNode`, or null when it is one. What its `childLevels` hold is not looked at. */
export function problemWithNode(node: unknown): string | null {
  if (!isPlainObject(node)) return `: expected a row, got ${describeValue(node)}`;
  const { rowKey, kind, depth, values, group, childLevels } = node;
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
  if (!isPlainObject(values)) return `${formatRowKey(rowKey)}: values must be an object, got ${describeValue(values)}`;
  if (kind === "group-header" && !isGroupRowFacts(group)) {
    return `${formatRowKey(rowKey)}: a group-header must have a group with a label and a count, got ${describeValue(group)}`;
  }
  if (childLevels !== undefined && !isPlainObject(childLevels)) {
    return `${formatRowKey(rowKey)}: childLevels must be an object with a list for each child level, got ${describeValue(childLevels)}`;
  }
  return null;
}

/** Whether a heading can be drawn from `group`: of what is in it, the grid reads the label and the count. */
function isGroupRowFacts(group: unknown): boolean {
  return isPlainObject(group) && typeof group.label === "string" && typeof group.count === "number";
}

/** Names a row in an error: ` (rowKey "1")`. */
export function formatRowKey(rowKey: RowKey): string {
  return ` (rowKey ${JSON.stringify(rowKey)})`;
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Names a value that should have been something else, in an error. */
export function describeValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "a list";
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  return value === undefined ? "nothing" : `a value of type ${typeof value}`;
}
