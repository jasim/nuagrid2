// Whether the grid can show what a host gave as a row. It comes from outside the
// type system as often as not (a server's JSON, an `any`), so it is read as
// `unknown`. Nothing under a row is read here: each level is fetched alone.

import type { RowKey } from "./identity";
import { TREE_NODE_KINDS } from "./level-row";

/** Why `node` is not a `TreeNode`, or null when it is one. What its `children` hold is not looked at. */
export function problemWithNode(node: unknown): string | null {
  if (!isPlainObject(node)) return `: expected a row, got ${describeValue(node)}`;
  const { rowKey, kind, values, children } = node;
  if (typeof rowKey !== "string" || rowKey === "") {
    return `: rowKey must be a non-empty string, got ${describeValue(rowKey)}`;
  }
  if (kind !== undefined && !(TREE_NODE_KINDS as readonly unknown[]).includes(kind)) {
    return `${formatRowKey(rowKey)}: unknown kind ${describeValue(kind)}`;
  }
  if (!isPlainObject(values)) return `${formatRowKey(rowKey)}: values must be an object, got ${describeValue(values)}`;
  if (children !== undefined && !isPlainObject(children)) {
    return `${formatRowKey(rowKey)}: children must be an object with a list for each child level, got ${describeValue(children)}`;
  }
  return null;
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
