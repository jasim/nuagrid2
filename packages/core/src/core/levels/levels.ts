// The levels that are open, and which rows show their detail levels.
//
// A level exists only while it is on show: the root, and the levels under each
// expanded row. When its row collapses or leaves the data it goes, and so do
// the levels below it. This module knows nothing of what is in a level: it is
// told which rows came or went, and asks whether a row can have levels.

import {
  capabilitiesFor,
  childPath,
  createDetailsExpansion,
  isDetailsExpanded,
  makeEntityRowId,
  pathLevelName,
  pathParent,
  PMap,
  rootPath,
  rowKey,
  withDetailsExpanded,
  type ColId,
  type DefaultExpanded,
  type DetailLevel,
  type DetailsExpansion,
  type GridPath,
  type LevelId,
  type LevelRow,
  type RowId,
  type RowsChange,
} from "../shared";

/** The part of a grid schema the core reads: which levels exist, and how they nest. */
export type GridStructure = {
  readonly rootLevel: string;
  readonly levels: Readonly<
    Record<
      string,
      {
        readonly columns: readonly { readonly id: ColId }[];
        readonly childLevels: readonly string[];
      }
    >
  >;
};

/** What others may know of one level. */
export type LevelInfo = DetailLevel & {
  /** The adapter's side of it. Its rows can be fetched once it is attached. */
  readonly adapter:
    | { readonly is: "pending" | "attached" }
    | { readonly is: "failed"; readonly error: Error };
  /** Counts the times the adapter was asked for it, so that asking again is different work. */
  readonly attempt: number;
};

type LevelRecord = LevelInfo & {
  /** The levels a row of this one can open, in schema order. */
  readonly childLevels: readonly string[];
  /** The open detail levels of each row that is expanded, in schema order. The same list for as long as they stay open. */
  readonly detailsByRow: PMap<RowId, readonly DetailLevel[]>;
};

type Fields = {
  readonly byId: PMap<LevelId, LevelRecord>;
  /** The id of the next level to open. */
  readonly nextId: LevelId;
  /** Goes up whenever a level opens or closes. */
  readonly revision: number;
  /** Which rows of any level show their detail levels. */
  readonly expansion: DetailsExpansion;
  /** Fixed for the life of the grid. */
  readonly structure: GridStructure;
};

declare const hidden: unique symbol;
/** Read and changed only by the functions here. */
export type Levels = { readonly [hidden]: true };
const asLevels = (fields: Fields) => fields as unknown as Levels;
const fieldsOf = (levels: Levels) => levels as unknown as Fields;

export type LevelsChange =
  /** It opened, for a row of which a change is reported as well. */
  | { readonly what: "opened"; readonly level: LevelId; readonly path: GridPath }
  /** It closed, for a row that went or of which a change is reported as well. */
  | { readonly what: "closed"; readonly level: LevelId; readonly path: GridPath }
  /** The adapter's side of it changed. `error` is why it could not be had, if it could not. */
  | { readonly what: "adapter"; readonly level: LevelId; readonly error?: Error }
  /** A row of it shows or hides its detail levels. */
  | { readonly what: "details"; readonly level: LevelId; readonly row: RowId };

/** The next value, the same object when nothing changed, and what changed. */
export type LevelsEdit = readonly [Levels, readonly LevelsChange[]];

const ROOT: LevelId = 1;
const NO_DETAILS: readonly DetailLevel[] = [];

/** The root level alone, waiting for the adapter's side of it. */
export function createLevels(structure: GridStructure, defaultExpanded: DefaultExpanded): Levels {
  const editor = levelsEditor({
    byId: PMap.empty(),
    nextId: ROOT,
    revision: -1, // The root is there from the start, at revision 0.
    expansion: createDetailsExpansion(defaultExpanded),
    structure,
  });
  editor.open(rootPath(structure.rootLevel));
  return editor.finish()[0];
}

/** No level at all, for a grid that has ended. */
export function withoutLevels(levels: Levels): Levels {
  return asLevels({ ...fieldsOf(levels), byId: PMap.empty(), expansion: createDetailsExpansion("none") });
}

// -- Questions --

/** The root level's id, which stays the same for the life of the grid. */
export function rootLevelOf(_levels: Levels): LevelId {
  return ROOT;
}

export function levelsRevision(levels: Levels): number {
  return fieldsOf(levels).revision;
}

export function levelInfo(levels: Levels, id: LevelId): LevelInfo | undefined {
  return fieldsOf(levels).byId.get(id);
}

/** Every open level. Costs as much as there are of them. */
export function levelIds(levels: Levels): readonly LevelId[] {
  const ids: LevelId[] = [];
  fieldsOf(levels).byId.forEach((_level, id) => ids.push(id));
  return ids;
}

/** The open level at `path`, found by going down from the root, or undefined when none is open there. */
export function levelAt(levels: Levels, path: GridPath): LevelInfo | undefined {
  return recordAt(fieldsOf(levels), path);
}

function recordAt(fields: Fields, path: GridPath): LevelRecord | undefined {
  const above = pathParent(path);
  if (above === null) {
    const root = fields.byId.get(ROOT);
    return root?.path === path ? root : undefined;
  }
  // Only an entity has levels under it, whichever kind of entity it is.
  const row = makeEntityRowId(above.parent, above.parentRowKey);
  const details = recordAt(fields, above.parent)?.detailsByRow.get(row);
  const detail = details?.find((each) => each.path === path);
  return detail && fields.byId.get(detail.id);
}

/** Whether a row of a level has detail levels to show or hide. The one statement of the rule. */
export function canExpandDetails(levels: Levels, level: LevelId, row: LevelRow): boolean {
  const record = fieldsOf(levels).byId.get(level);
  return record !== undefined && record.childLevels.length > 0 && capabilitiesFor(row.kind).expandable === "toggle";
}

/** The detail levels a row shows, in schema order, or null while they are collapsed. The same list for as long as they stay open. */
export function detailsOf(levels: Levels, level: LevelId, row: RowId): readonly DetailLevel[] | null {
  const { byId, expansion } = fieldsOf(levels);
  if (!isDetailsExpanded(expansion, row)) return null;
  return byId.get(level)?.detailsByRow.get(row) ?? NO_DETAILS;
}

// -- Changes --

/** The adapter has given its side of a level that was waiting for it. */
export function adapterAttached(levels: Levels, id: LevelId): LevelsEdit {
  return withAdapter(levels, id, "pending", { is: "attached" });
}

/** The adapter could not give its side of a level that was waiting for it. */
export function adapterFailed(levels: Levels, id: LevelId, error: Error): LevelsEdit {
  return withAdapter(levels, id, "pending", { is: "failed", error });
}

/** Asks the adapter once more for its side of a level, after it failed. */
export function adapterWanted(levels: Levels, id: LevelId): LevelsEdit {
  return withAdapter(levels, id, "failed", { is: "pending" });
}

function withAdapter(
  levels: Levels,
  id: LevelId,
  from: LevelInfo["adapter"]["is"],
  adapter: LevelInfo["adapter"],
): LevelsEdit {
  const fields = fieldsOf(levels);
  const level = fields.byId.get(id);
  if (level?.adapter.is !== from) return [levels, []];
  const attempt = adapter.is === "pending" ? level.attempt + 1 : level.attempt;
  return [
    asLevels({ ...fields, byId: fields.byId.set(id, { ...level, adapter, attempt }) }),
    [{ what: "adapter", level: id, ...(adapter.is === "failed" ? { error: adapter.error } : {}) }],
  ];
}

/** Shows or hides the detail levels of a row that can have them, opening or closing them. */
export function withRowExpanded(levels: Levels, id: LevelId, row: RowId, expanded: boolean): LevelsEdit {
  const fields = fieldsOf(levels);
  if (isDetailsExpanded(fields.expansion, row) === expanded) return [levels, []];
  const editor = levelsEditor({ ...fields, expansion: withDetailsExpanded(fields.expansion, row, expanded) });
  editor.changes.push({ what: "details", level: id, row });
  if (expanded) editor.openUnder(id, [row]);
  else editor.closeUnder(id, [row]);
  return editor.finish();
}

/**
 * Brings the levels under a level in step with its rows, which changed as
 * `change` says: closes those of rows that went or can have none now, and
 * opens those of rows that came and are expanded. `canExpand` answers for the
 * rows there are now, and is false for any other.
 */
export function followRows(
  levels: Levels,
  id: LevelId,
  change: RowsChange,
  canExpand: (row: RowId) => boolean,
): LevelsEdit {
  const fields = fieldsOf(levels);
  const level = fields.byId.get(id);
  if (!level || level.childLevels.length === 0) return [levels, []];

  const ended: RowId[] = [];
  const endIfDone = (row: RowId) => {
    if (level.detailsByRow.has(row) && !canExpand(row)) ended.push(row);
  };
  if (change.kind === "order") level.detailsByRow.forEach((_details, row) => endIfDone(row));
  else change.rows.forEach(endIfDone);

  // A row that is the same object as before has the levels it should.
  const shown = change.rows.filter(
    (row) => !level.detailsByRow.has(row) && isDetailsExpanded(fields.expansion, row) && canExpand(row),
  );
  if (ended.length === 0 && shown.length === 0) return [levels, []];

  const editor = levelsEditor(fields);
  editor.closeUnder(id, ended);
  editor.openUnder(id, shown);
  return editor.finish();
}

/** Opens and closes levels on the way to the next `Levels`, noting each. */
function levelsEditor(fields: Fields) {
  const { structure } = fields;
  let { byId, nextId } = fields;
  const changes: LevelsChange[] = [];
  let hasOpenedOrClosed = false;

  function open(path: GridPath): DetailLevel {
    const detail: DetailLevel = { id: nextId++, path };
    byId = byId.set(detail.id, {
      ...detail,
      adapter: { is: "pending" },
      attempt: 1,
      childLevels: structure.levels[pathLevelName(path)]?.childLevels ?? [],
      detailsByRow: PMap.empty(),
    });
    changes.push({ what: "opened", level: detail.id, path });
    hasOpenedOrClosed = true;
    return detail;
  }

  function close(details: readonly DetailLevel[]): void {
    for (const { id, path } of details) {
      const level = byId.get(id);
      if (!level) continue;
      byId = byId.delete(id);
      changes.push({ what: "closed", level: id, path });
      hasOpenedOrClosed = true;
      level.detailsByRow.forEach(close);
    }
  }

  function openUnder(id: LevelId, rows: readonly RowId[]): void {
    if (rows.length === 0) return;
    const level = byId.get(id)!;
    let { detailsByRow } = level;
    for (const row of rows) {
      detailsByRow = detailsByRow.set(
        row,
        level.childLevels.map((name) => open(childPath(level.path, rowKey(row), name))),
      );
    }
    byId = byId.set(id, { ...level, detailsByRow });
  }

  function closeUnder(id: LevelId, rows: readonly RowId[]): void {
    if (rows.length === 0) return;
    const level = byId.get(id)!;
    let { detailsByRow } = level;
    for (const row of rows) {
      close(detailsByRow.get(row) ?? NO_DETAILS);
      detailsByRow = detailsByRow.delete(row);
    }
    byId = byId.set(id, { ...level, detailsByRow });
  }

  return {
    changes,
    open,
    openUnder,
    closeUnder,
    finish(): LevelsEdit {
      const revision = hasOpenedOrClosed ? fields.revision + 1 : fields.revision;
      return [asLevels({ ...fields, byId, nextId, revision }), changes];
    },
  };
}
