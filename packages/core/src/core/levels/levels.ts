// The levels that are open, and which rows show their detail levels.
//
// A level exists only while it is on show: the root, and the levels under each
// expanded row. When its row collapses or leaves the data it goes, and so do
// the levels below it. This module knows nothing of what is in a level: it is
// told which rows came or went, and asks whether a row can have levels.
//
// Names: "child" is for structure, the levels a schema declares under another
// and where they sit (`childLevels`, `childPath`). "Details" are the levels
// open under a row (`detailsOf`). Tree and group rows expand too, so a name for
// expanding these says so: `detailsExpanded`, not `rowExpanded`.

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
  type DetailsExpansion,
  type GridPath,
  type LevelId,
  type LevelRef,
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
export type LevelInfo = LevelRef & {
  /** Whether the data source has given its `DataSourceLevel`. Its rows can be fetched once that is received. */
  readonly dataSourceLevel:
    | { readonly status: "pending" | "received" }
    | { readonly status: "failed"; readonly error: Error };
  /** Counts the times the data source was asked for it, so that asking again is different work. */
  readonly attempt: number;
};

type LevelRecord = LevelInfo & {
  /** The levels a row of this one can open, in schema order. */
  readonly childLevels: readonly string[];
  /** The open detail levels of each row that is expanded, in schema order. The same list for as long as they stay open. */
  readonly detailsByRow: PMap<RowId, readonly LevelRef[]>;
};

/** By convention, only the functions here read its fields or make a new one. */
export type Levels = {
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

export type LevelsChange =
  /** It opened, for a row of which a change is reported as well. */
  | { readonly kind: "opened"; readonly level: LevelId; readonly path: GridPath }
  /** It closed, for a row that went or of which a change is reported as well. */
  | { readonly kind: "closed"; readonly level: LevelId; readonly path: GridPath }
  /** Its `dataSourceLevel` changed. `error` is why the data source could not give it, if it could not. */
  | { readonly kind: "dataSourceLevel"; readonly level: LevelId; readonly error?: Error }
  /** A row of it shows or hides its detail levels. */
  | { readonly kind: "details"; readonly level: LevelId; readonly row: RowId };

/** The next value, the same object when nothing changed, and what changed. */
export type LevelsEdit = readonly [Levels, readonly LevelsChange[]];

const ROOT: LevelId = 1;
const NO_DETAILS: readonly LevelRef[] = [];

/** The root level alone, waiting for its `DataSourceLevel`. */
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

/** Closes every level, the root too, for a grid that has ended. */
export function closeAllLevels(levels: Levels): Levels {
  return { ...levels, byId: PMap.empty(), expansion: createDetailsExpansion("none") };
}

// -- Questions --

/** The root level's id, which stays the same for the life of the grid. */
export function rootLevelOf(_levels: Levels): LevelId {
  return ROOT;
}

export function levelsRevision(levels: Levels): number {
  return levels.revision;
}

export function levelInfo(levels: Levels, id: LevelId): LevelInfo | undefined {
  return levels.byId.get(id);
}

/** Every open level. Costs as much as there are of them. */
export function levelIds(levels: Levels): readonly LevelId[] {
  const ids: LevelId[] = [];
  levels.byId.forEach((_level, id) => ids.push(id));
  return ids;
}

/** The open level at `path`, found by going down from the root, or undefined when none is open there. */
export function levelAt(levels: Levels, path: GridPath): LevelInfo | undefined {
  return recordAt(levels, path);
}

function recordAt(levels: Levels, path: GridPath): LevelRecord | undefined {
  const above = pathParent(path);
  if (above === null) {
    const root = levels.byId.get(ROOT);
    return root?.path === path ? root : undefined;
  }
  // Only an entity has levels under it, whichever kind of entity it is.
  const row = makeEntityRowId(above.parent, above.parentRowKey);
  const details = recordAt(levels, above.parent)?.detailsByRow.get(row);
  const detail = details?.find((each) => each.path === path);
  return detail && levels.byId.get(detail.id);
}

/** Whether a row of a level has detail levels to show or hide. The one statement of the rule. */
export function canExpandDetails(levels: Levels, level: LevelId, row: LevelRow): boolean {
  const record = levels.byId.get(level);
  return record !== undefined && record.childLevels.length > 0 && capabilitiesFor(row.kind).expandable === "toggle";
}

/** The detail levels a row shows, in schema order, or null while they are collapsed. The same list for as long as they stay open. */
export function detailsOf(levels: Levels, level: LevelId, row: RowId): readonly LevelRef[] | null {
  const { byId, expansion } = levels;
  if (!isDetailsExpanded(expansion, row)) return null;
  return byId.get(level)?.detailsByRow.get(row) ?? NO_DETAILS;
}

// -- Changes --

/** The data source has given the `DataSourceLevel` that a level was waiting for. */
export function dataSourceLevelReceived(levels: Levels, id: LevelId): LevelsEdit {
  return setDataSourceLevel(levels, id, "pending", { status: "received" });
}

/** The data source could not give the `DataSourceLevel` that a level was waiting for. */
export function dataSourceLevelFailed(levels: Levels, id: LevelId, error: Error): LevelsEdit {
  return setDataSourceLevel(levels, id, "pending", { status: "failed", error });
}

/** Asks the data source once more for the `DataSourceLevel` of a level, after it failed. */
export function requestDataSourceLevelAgain(levels: Levels, id: LevelId): LevelsEdit {
  return setDataSourceLevel(levels, id, "failed", { status: "pending" });
}

function setDataSourceLevel(
  levels: Levels,
  id: LevelId,
  from: LevelInfo["dataSourceLevel"]["status"],
  dataSourceLevel: LevelInfo["dataSourceLevel"],
): LevelsEdit {
  const level = levels.byId.get(id);
  if (level?.dataSourceLevel.status !== from) return [levels, []];
  const attempt = dataSourceLevel.status === "pending" ? level.attempt + 1 : level.attempt;
  return [
    { ...levels, byId: levels.byId.set(id, { ...level, dataSourceLevel, attempt }) },
    [
      {
        kind: "dataSourceLevel",
        level: id,
        ...(dataSourceLevel.status === "failed" ? { error: dataSourceLevel.error } : {}),
      },
    ],
  ];
}

/** Shows or hides the detail levels of a row that can have them, opening or closing them. */
export function setRowDetailsExpanded(levels: Levels, id: LevelId, row: RowId, expanded: boolean): LevelsEdit {
  if (isDetailsExpanded(levels.expansion, row) === expanded) return [levels, []];
  const editor = levelsEditor({ ...levels, expansion: withDetailsExpanded(levels.expansion, row, expanded) });
  editor.changes.push({ kind: "details", level: id, row });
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
  const level = levels.byId.get(id);
  if (!level || level.childLevels.length === 0) return [levels, []];

  const ended: RowId[] = [];
  const endIfDone = (row: RowId) => {
    if (level.detailsByRow.has(row) && !canExpand(row)) ended.push(row);
  };
  if (change.kind === "order") level.detailsByRow.forEach((_details, row) => endIfDone(row));
  else change.rows.forEach(endIfDone);

  // A row that is the same object as before has the levels it should.
  const shown = change.rows.filter(
    (row) => !level.detailsByRow.has(row) && isDetailsExpanded(levels.expansion, row) && canExpand(row),
  );
  if (ended.length === 0 && shown.length === 0) return [levels, []];

  const editor = levelsEditor(levels);
  editor.closeUnder(id, ended);
  editor.openUnder(id, shown);
  return editor.finish();
}

/** Opens and closes levels on the way to the next `Levels`, noting each. */
function levelsEditor(levels: Levels) {
  const { structure } = levels;
  let { byId, nextId } = levels;
  const changes: LevelsChange[] = [];
  let hasOpenedOrClosed = false;

  function open(path: GridPath): LevelRef {
    const ref: LevelRef = { id: nextId++, path };
    byId = byId.set(ref.id, {
      ...ref,
      dataSourceLevel: { status: "pending" },
      attempt: 1,
      childLevels: structure.levels[pathLevelName(path)]?.childLevels ?? [],
      detailsByRow: PMap.empty(),
    });
    changes.push({ kind: "opened", level: ref.id, path });
    hasOpenedOrClosed = true;
    return ref;
  }

  function close(details: readonly LevelRef[]): void {
    for (const { id, path } of details) {
      const level = byId.get(id);
      if (!level) continue;
      byId = byId.delete(id);
      changes.push({ kind: "closed", level: id, path });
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
      const revision = hasOpenedOrClosed ? levels.revision + 1 : levels.revision;
      return [{ ...levels, byId, nextId, revision }, changes];
    },
  };
}
