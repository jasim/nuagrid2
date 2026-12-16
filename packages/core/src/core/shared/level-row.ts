// The universal row shape and the input nodes it comes from.
//
// Displayed-row derivation emits a uniform `LevelRow` regardless of source
// kind (`record`, `draft`, `computed-record`, `group-header`, `summary`,
// `chrome`). Consumers and renderers branch on `kind` (and optional opaque
// `variant`) for display; the grid's interaction layer branches only through
// `capabilitiesFor(kind)` — never on `kind` directly.
//
// `DisplayedRows` is the full row-content read model. It provides O(1)
// lookup by RowId (`displayedRowById`, through rowIndexById) and by position
// because the keyboard handler, range selection, and scroll routing all need
// both.
//
// `DisplayedRowSequence` is deliberately thinner: body components need only
// the ordered row references required to mount row shells. Keeping sequence
// identity separate from row-object identity lets a cell edit wake only that
// row's subscriber instead of remapping the whole body.

import type { ColId, GridPath, RowId, RowKey } from "./identity";
import type { GroupRowFacts } from "./group";
import type { RowKind } from "./row-kind";

export type { RowKind };
export { rowKinds } from "./row-kind";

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
        readonly path: GridPath;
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
// displayed: a collapsed parent still reports its children.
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
export const treeNodeKinds = ["record", "computed-record", "summary"] as const;

/**
 * A row as the host gives it, with the rows under it.
 *
 * A node is immutable, and so is everything in it. The grid takes a node that
 * is the same object in the same place to be unchanged, children included, and
 * does not draw it again. To change a row, pass a new node for it and for each
 * row above it; the others may be the same objects.
 */
export type TreeNode = {
  readonly rowKey: RowKey;
  readonly levelName: string;
  readonly values: Readonly<Record<ColId, unknown>>;
  readonly children?: Readonly<Record<string, TreeNode | readonly TreeNode[]>>;
  readonly childChromeRows?: Readonly<Record<string, readonly ChromeRow[]>>;
  readonly kind?: (typeof treeNodeKinds)[number];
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
      readonly source: TreeNode;
      readonly variant?: string;
      // Present only in a tree level or a grouped level.
      readonly tree?: TreeRowFacts;
    }
  | {
      readonly kind: "computed-record";
      readonly id: RowId;
      readonly selectable: boolean;
      readonly values: Readonly<Record<ColId, unknown>>;
      readonly source: TreeNode;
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
      readonly source: TreeNode;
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

export type TreeBackedLevelRow = Extract<
  LevelRow,
  { kind: "record" | "computed-record" | "summary" }
>;

export type ChromeLevelRow = Extract<LevelRow, { kind: "chrome" }>;

export function isTreeBackedRow(row: LevelRow): row is TreeBackedLevelRow {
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

export function treeNodeForRow(row: LevelRow): TreeNode | null {
  return isTreeBackedRow(row) ? row.source : null;
}

export function isChromeRow(row: LevelRow): row is ChromeLevelRow {
  return row.kind === "chrome";
}

export function chromeSourceForRow(row: LevelRow): ChromeRow | null {
  return isChromeRow(row) ? row.source : null;
}

/**
 * The tree facts of a row in a tree level or a grouped level, `undefined` in
 * any other level.
 */
export function treeFactsOf(row: LevelRow): TreeRowFacts | undefined {
  return "tree" in row ? row.tree : undefined;
}

export type DisplayedRowRef = {
  readonly id: RowId;
  // What a renderer keys the row's element by. It is the id, except that a
  // saved draft, whose id changes, keeps the key and so the element it had.
  readonly renderKey: RowId;
  readonly kind: RowKind;
  readonly variant?: string;
};

export type DisplayedRowSequence = {
  readonly rows: readonly DisplayedRowRef[];
};

export type DisplayedRows = {
  readonly rows: readonly LevelRow[];
  readonly rowIndexById: ReadonlyMap<RowId, number>;
};

/** The displayed row with `rowId`, or undefined when none is displayed. */
export function displayedRowById(
  displayed: DisplayedRows,
  rowId: RowId,
): LevelRow | undefined {
  const index = displayed.rowIndexById.get(rowId);
  return index === undefined ? undefined : displayed.rows[index];
}
