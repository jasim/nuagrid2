// Checks a host's rows before the grid builds anything from them.
//
// The rows come from outside the type system as often as not (a server's JSON,
// an `any`), so this reads them as `unknown`. Whatever passes here, `withData`
// can build without throwing.

import { treeNodeKinds } from "../shared";
import type { GridStructure } from "./grid-state";

/** What is wrong with the rows, and where, or null when the grid can show them. */
export function problemWithData(structure: GridStructure, data: unknown): string | null {
  try {
    return problemWithRows(structure, structure.rootLevel, data, "", new Set());
  } catch (error) {
    // Reading host data can run host code: a getter, or a proxy that was revoked.
    return `the rows could not be read: ${error instanceof Error ? error.message : "reading them threw"}`;
  }
}

function problemWithRows(
  structure: GridStructure,
  levelName: string,
  rows: unknown,
  parent: string,
  ancestors: ReadonlySet<unknown>,
): string | null {
  const level = parent === "" ? levelName : `${parent} > ${levelName}`;
  if (!Array.isArray(rows)) return `${level}: expected a list of rows, got ${describe(rows)}`;

  const childLevels = structure.levels[levelName]?.childLevels ?? [];
  const indexByKey = new Map<string, number>();

  // By index, because a list's own iteration is host code and `forEach` skips holes.
  for (let index = 0; index < rows.length; index++) {
    const node: unknown = rows[index];
    const place = `${level}[${index}]`;
    if (!isRecord(node)) return `${place}: expected a row, got ${describe(node)}`;

    const { rowKey, kind, columns, children } = node;
    if (typeof rowKey !== "string" || rowKey === "") {
      return `${place}: rowKey must be a non-empty string, got ${describe(rowKey)}`;
    }
    const row = `${place} (rowKey ${JSON.stringify(rowKey)})`;
    const twin = indexByKey.get(rowKey);
    if (twin !== undefined) return `${row}: ${level}[${twin}] already has this rowKey`;
    indexByKey.set(rowKey, index);

    if (kind !== undefined && !(treeNodeKinds as readonly unknown[]).includes(kind)) {
      return `${row}: unknown kind ${describe(kind)}`;
    }
    if (!isRecord(columns)) return `${row}: columns must be an object, got ${describe(columns)}`;

    if (children === undefined) continue;
    if (!isRecord(children)) {
      return `${row}: children must be an object of rows by level name, got ${describe(children)}`;
    }
    if (ancestors.has(node)) return `${row}: the row is inside itself`;
    const family = new Set(ancestors).add(node);
    for (const childLevelName of childLevels) {
      const entry = children[childLevelName];
      if (entry === undefined) continue;
      // A single child may be given without a list around it.
      const childRows = isRecord(entry) ? [entry] : entry;
      const problem = problemWithRows(structure, childLevelName, childRows, row, family);
      if (problem !== null) return problem;
    }
  }
  return null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "a list";
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  return value === undefined ? "nothing" : `a value of type ${typeof value}`;
}
