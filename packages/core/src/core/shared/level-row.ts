// The universal row shape and the input nodes it comes from.
//
// Listed-row derivation emits a uniform `LevelRow` regardless of source
// kind (`record`, `draft`, `computed-record`, `group-header`, `summary`,
// `chrome`). Consumers and renderers branch on `kind` (and optional opaque
// `variant`) for display; the grid's interaction layer branches only through
// `capabilitiesFor(kind)` — never on `kind` directly.
//
// A row is made from what its owner holds, and holds nothing more: the row of
// a node is `createLevelRow(rowId, node)`, made again when read. What stays
// the same object while a row is unchanged is its node, never the row.
//
// How the rows of a level are kept and read is the business of `listed-rows`.

import { capabilitiesFor } from "./capabilities";
import type { ColId, RowKey } from "./identity";
import type { LevelPath } from "./level-path";
import type { RowId } from "./row-id";
import type { GroupRowFacts } from "./group";
import type { RowKind } from "./row-kind";

export type { RowKind };
export { ROW_KINDS } from "./row-kind";

export type ChromeRow = {
  // Stable key inside its scope — a level snapshot's chromeRows array, or a
  // parent node's childChromeRows for that child level.
  readonly rowKey: RowKey;
  readonly values: Readonly<Record<ColId, unknown>>;
  readonly variant?: string;
};

export type DraftRow = {
  readonly rowKey: RowKey;
  readonly values: Readonly<Record<ColId, unknown>>;
  readonly state: DraftRowState;
  readonly variant?: string;
  // A key collision: a loaded row holds the key of this draft, which the
  // grid has not sent, and the draft hides it. Set by the data source in
  // `LevelSnapshot.drafts`; the grid moves the draft to a fresh key.
  readonly keyTaken?: true;
};

// Where a draft stands: unsaved (`editing`), its insert queued or in flight
// (`saving`), refused (`failed`), or its save's outcome unknown
// (`maybeSaved`, with the refusal of a second save when there was one).
export type DraftRowState =
  | { readonly status: "editing" }
  | { readonly status: "saving" }
  | { readonly status: "failed"; readonly reason: string }
  | { readonly status: "maybeSaved"; readonly reason?: string };

/**
 * Whether a draft in `state` takes edits. Every draft does: an edit to a
 * draft whose insert is out is a set queued behind the insert.
 */
export function canEditDraft(_state: DraftRowState): boolean {
  return true;
}

/** Whether a cell value is empty: `null`, `undefined` or `""`. */
export function isEmptyCellValue(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

export type DraftRowsConfig =
  | false
  | {
      readonly isBlank?: (values: Readonly<Record<ColId, unknown>>) => boolean;
      /**
       * The key of a draft the grid makes (the blank entry row, a
       * new child of a tree row, a draft moved off a key a loaded row took).
       * It must be non-empty and not taken: held by no loaded row, no draft
       * (`existing`) and no save in flight of the level, which `isTaken`
       * answers. A taken key is refused when the draft is made, and the call
       * that made it throws. When the grid makes the draft while it handles
       * a source's snapshot (a draft moved off a key a fetch brought, or the
       * entry row of a level a fetch emptied), there is no such call: the
       * runtime faults.
       */
      readonly createRowKey?: (context: {
        readonly path: LevelPath;
        readonly existing: readonly DraftRow[];
        readonly isTaken: (rowKey: RowKey) => boolean;
      }) => RowKey;
    };

export type LevelOptions = {
  readonly allowDrafts?: boolean;
};

// Where a row sits in a tree level (`LevelSchema.tree`), or in a grouped
// level, whose group-header rows are the parents of the rows they hold. Counts
// describe the source snapshot plus drafts, not only the rows currently
// listed: a collapsed parent still reports its children.
export type TreeRowFacts = {
  // 0 = top level.
  readonly depth: number;
  // `null` at top level, including rows whose parent is missing.
  readonly parentId: RowId | null;
  readonly childCount: number;
  // Always `false` for a row without children.
  readonly isExpanded: boolean;
  // 1-based position among the row's siblings.
  readonly positionInSet: number;
  readonly setSize: number;
  // Present only because a descendant matched the source's filter.
  readonly isFilterContext: boolean;
};

/** The kinds a host may give a row. The grid itself makes rows of the other kinds. */
export const ROW_NODE_KINDS = ["record", "computed-record", "summary"] as const;

/**
 * A row as the host gives it: the node a data source holds for a row of
 * `record`, `computed-record` or `summary` kind. The rows of a tree level
 * (`LevelSchema.tree`) are nodes of one level, linked by a parent-key field.
 *
 * A node is immutable, and so is everything in it. The grid takes a node that
 * is the same object in the same place to be unchanged, child levels included,
 * and does not draw it again. To change a row, pass a new node for it and for
 * each row above it; the others may be the same objects.
 */
export type RowNode = {
  readonly rowKey: RowKey;
  readonly levelName: string;
  readonly values: Readonly<Record<ColId, unknown>>;
  /**
   * The rows of each child level (`LevelSchema.childLevels`) under this row, by
   * level name. Only `createInMemoryDataSource` reads them: a grid fetches each
   * level alone, so a fetch answers with the rows of its own level.
   */
  readonly childLevels?: Readonly<Record<string, RowNode | readonly RowNode[]>>;
  readonly childChromeRows?: Readonly<Record<string, readonly ChromeRow[]>>;
  readonly kind?: (typeof ROW_NODE_KINDS)[number];
  readonly variant?: string;
};

// Discriminated union: render and level-assembly branch on `kind` (and
// optional opaque `variant`); the interaction layer branches only via
// `capabilitiesFor(kind)`.
export type LevelRow =
  | {
      readonly kind: "record";
      readonly id: RowId;
      readonly selectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: RowNode;
      readonly variant?: string;
      // Present only in a tree level or a grouped level.
      readonly tree?: TreeRowFacts;
    }
  | {
      readonly kind: "computed-record";
      readonly id: RowId;
      readonly selectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: RowNode;
      readonly variant?: string;
      // Present only in a tree level or a grouped level.
      readonly tree?: TreeRowFacts;
    }
  | {
      readonly kind: "draft";
      readonly id: RowId;
      readonly selectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: DraftRow;
      readonly variant?: string;
      // Present only in a tree level or a grouped level.
      readonly tree?: TreeRowFacts;
    }
  | {
      // A group header of a grouped level (`LevelSnapshot.grouping`), made by
      // the grid from the source's group. `values` holds the group's aggregates.
      readonly kind: "group-header";
      readonly id: RowId;
      readonly selectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly group: GroupRowFacts;
      readonly variant?: string;
      // Its depth (0 for a top group), expansion, and its inner groups or
      // rows as children.
      readonly tree: TreeRowFacts;
    }
  | {
      readonly kind: "summary";
      readonly id: RowId;
      readonly selectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: RowNode;
      readonly variant?: string;
    }
  | {
      readonly kind: "chrome";
      readonly id: RowId;
      readonly selectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: ChromeRow;
      readonly variant?: string;
    };

export type LevelRowOfKind<Kind extends RowKind> = Extract<
  LevelRow,
  { kind: Kind }
>;

export type NodeBackedLevelRow = Extract<
  LevelRow,
  { kind: "record" | "computed-record" | "summary" }
>;

export type ChromeLevelRow = Extract<LevelRow, { kind: "chrome" }>;

/** The kind of the row a node is. A node that does not say is a record. */
export function rowKindOf(node: RowNode): NodeBackedLevelRow["kind"] {
  return node.kind ?? "record";
}

/** The row of `node`, whose id is `rowId`. A new object each time: what stays the same is the node. */
export function createLevelRow(rowId: RowId, node: RowNode): NodeBackedLevelRow {
  const kind = rowKindOf(node);
  return {
    kind,
    id: rowId,
    selectable: capabilitiesFor(kind).selectable,
    values: node.values,
    source: node,
    ...(node.variant !== undefined ? { variant: node.variant } : {}),
  };
}

export function isNodeBackedRow(row: LevelRow): row is NodeBackedLevelRow {
  switch (row.kind) {
    case "record":
    case "computed-record":
    case "summary":
      return true;
    case "draft":
    case "group-header":
    case "chrome":
      return false;
  }
}

export function rowNodeOf(row: LevelRow): RowNode | null {
  return isNodeBackedRow(row) ? row.source : null;
}

export function isChromeRow(row: LevelRow): row is ChromeLevelRow {
  return row.kind === "chrome";
}

export function chromeSourceOf(row: LevelRow): ChromeRow | null {
  return isChromeRow(row) ? row.source : null;
}

/**
 * The tree facts of a row in a tree level or a grouped level, `undefined` in
 * any other level.
 */
export function treeFactsOf(row: LevelRow): TreeRowFacts | undefined {
  return "tree" in row ? row.tree : undefined;
}
