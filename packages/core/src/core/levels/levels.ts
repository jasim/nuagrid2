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
// expanding these says so: `isDetailsExpanded`, not `rowExpanded`.

import {
  capabilitiesFor,
  childPath,
  createDetailsExpansion,
  createEntityRowId,
  isDetailsExpanded,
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
export type OpenLevels = {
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
  | { readonly kind: "opened"; readonly levelId: LevelId; readonly path: GridPath }
  /** It closed, for a row that went or of which a change is reported as well. */
  | { readonly kind: "closed"; readonly levelId: LevelId; readonly path: GridPath }
  /** Its `dataSourceLevel` changed. `error` is why the data source could not give it, if it could not. */
  | { readonly kind: "dataSourceLevel"; readonly levelId: LevelId; readonly error?: Error }
  /** A row of it shows or hides its detail levels. */
  | { readonly kind: "details"; readonly levelId: LevelId; readonly rowId: RowId };

/** The next value, the same object when nothing changed, and what changed. */
export type LevelsEdit = readonly [OpenLevels, readonly LevelsChange[]];

const ROOT: LevelId = 1;
const NO_DETAILS: readonly LevelRef[] = [];

/** The root level alone, waiting for its `DataSourceLevel`. */
export function createLevels(structure: GridStructure, defaultExpanded: DefaultExpanded): OpenLevels {
  const editor = createLevelsEditor({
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
export function closeAllLevels(openLevels: OpenLevels): OpenLevels {
  return { ...openLevels, byId: PMap.empty(), expansion: createDetailsExpansion("none") };
}

// -- Questions --

/** The root level's id, which stays the same for the life of the grid. */
export function rootLevelOf(_openLevels: OpenLevels): LevelId {
  return ROOT;
}

export function levelsRevision(openLevels: OpenLevels): number {
  return openLevels.revision;
}

export function levelInfo(openLevels: OpenLevels, levelId: LevelId): LevelInfo | undefined {
  return openLevels.byId.get(levelId);
}

/** Every open level. Costs as much as there are of them. */
export function levelIds(openLevels: OpenLevels): readonly LevelId[] {
  const ids: LevelId[] = [];
  openLevels.byId.forEach((_level, id) => ids.push(id));
  return ids;
}

/** The open level at `path`, found by going down from the root, or undefined when none is open there. */
export function levelAt(openLevels: OpenLevels, path: GridPath): LevelInfo | undefined {
  return recordAt(openLevels, path);
}

function recordAt(openLevels: OpenLevels, path: GridPath): LevelRecord | undefined {
  const above = pathParent(path);
  if (above === null) {
    const root = openLevels.byId.get(ROOT);
    return root?.path === path ? root : undefined;
  }
  // Only an entity has levels under it, whichever kind of entity it is.
  const rowId = createEntityRowId(above.parent, above.parentRowKey);
  const details = recordAt(openLevels, above.parent)?.detailsByRow.get(rowId);
  const detail = details?.find((each) => each.path === path);
  return detail && openLevels.byId.get(detail.id);
}

/** Whether a row of a level has detail levels to show or hide. The one statement of the rule. */
export function canExpandDetails(openLevels: OpenLevels, levelId: LevelId, row: LevelRow): boolean {
  const record = openLevels.byId.get(levelId);
  return record !== undefined && record.childLevels.length > 0 && capabilitiesFor(row.kind).expandable === "toggle";
}

/** The detail levels a row shows, in schema order, or null while they are collapsed. The same list for as long as they stay open. */
export function detailsOf(openLevels: OpenLevels, levelId: LevelId, rowId: RowId): readonly LevelRef[] | null {
  const { byId, expansion } = openLevels;
  if (!isDetailsExpanded(expansion, rowId)) return null;
  return byId.get(levelId)?.detailsByRow.get(rowId) ?? NO_DETAILS;
}

// -- Changes --

/** The data source has given the `DataSourceLevel` that a level was waiting for. */
export function dataSourceLevelReceived(openLevels: OpenLevels, levelId: LevelId): LevelsEdit {
  return setDataSourceLevel(openLevels, levelId, "pending", { status: "received" });
}

/** The data source could not give the `DataSourceLevel` that a level was waiting for. */
export function dataSourceLevelFailed(openLevels: OpenLevels, levelId: LevelId, error: Error): LevelsEdit {
  return setDataSourceLevel(openLevels, levelId, "pending", { status: "failed", error });
}

/** Asks the data source once more for the `DataSourceLevel` of a level, after it failed. */
export function requestDataSourceLevelAgain(openLevels: OpenLevels, levelId: LevelId): LevelsEdit {
  return setDataSourceLevel(openLevels, levelId, "failed", { status: "pending" });
}

function setDataSourceLevel(
  openLevels: OpenLevels,
  levelId: LevelId,
  from: LevelInfo["dataSourceLevel"]["status"],
  dataSourceLevel: LevelInfo["dataSourceLevel"],
): LevelsEdit {
  const level = openLevels.byId.get(levelId);
  if (level?.dataSourceLevel.status !== from) return [openLevels, []];
  const attempt = dataSourceLevel.status === "pending" ? level.attempt + 1 : level.attempt;
  return [
    { ...openLevels, byId: openLevels.byId.set(levelId, { ...level, dataSourceLevel, attempt }) },
    [
      {
        kind: "dataSourceLevel",
        levelId,
        ...(dataSourceLevel.status === "failed" ? { error: dataSourceLevel.error } : {}),
      },
    ],
  ];
}

/** Shows or hides the detail levels of a row that can have them, opening or closing them. */
export function setRowDetailsExpanded(
  openLevels: OpenLevels,
  levelId: LevelId,
  rowId: RowId,
  expanded: boolean,
): LevelsEdit {
  if (isDetailsExpanded(openLevels.expansion, rowId) === expanded) return [openLevels, []];
  const editor = createLevelsEditor({ ...openLevels, expansion: withDetailsExpanded(openLevels.expansion, rowId, expanded) });
  editor.changes.push({ kind: "details", levelId, rowId });
  if (expanded) editor.openUnder(levelId, [rowId]);
  else editor.closeUnder(levelId, [rowId]);
  return editor.finish();
}

/**
 * Brings the levels under a level in step with its rows, which changed as
 * `change` says: closes those of rows that went or can have none now, and
 * opens those of rows that came and are expanded. `canExpand` answers for the
 * rows there are now, and is false for any other.
 */
export function followRows(
  openLevels: OpenLevels,
  levelId: LevelId,
  change: RowsChange,
  canExpand: (rowId: RowId) => boolean,
): LevelsEdit {
  const level = openLevels.byId.get(levelId);
  if (!level || level.childLevels.length === 0) return [openLevels, []];

  const ended: RowId[] = [];
  const endIfDone = (rowId: RowId) => {
    if (level.detailsByRow.has(rowId) && !canExpand(rowId)) ended.push(rowId);
  };
  if (change.kind === "order") level.detailsByRow.forEach((_details, rowId) => endIfDone(rowId));
  else change.rowIds.forEach(endIfDone);

  // A row that is the same object as before has the levels it should.
  const shown = change.rowIds.filter(
    (rowId) => !level.detailsByRow.has(rowId) && isDetailsExpanded(openLevels.expansion, rowId) && canExpand(rowId),
  );
  if (ended.length === 0 && shown.length === 0) return [openLevels, []];

  const editor = createLevelsEditor(openLevels);
  editor.closeUnder(levelId, ended);
  editor.openUnder(levelId, shown);
  return editor.finish();
}

/** Opens and closes levels on the way to the next `OpenLevels`, noting each. */
function createLevelsEditor(openLevels: OpenLevels) {
  const { structure } = openLevels;
  let { byId, nextId } = openLevels;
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
    changes.push({ kind: "opened", levelId: ref.id, path });
    hasOpenedOrClosed = true;
    return ref;
  }

  function close(details: readonly LevelRef[]): void {
    for (const { id, path } of details) {
      const level = byId.get(id);
      if (!level) continue;
      byId = byId.delete(id);
      changes.push({ kind: "closed", levelId: id, path });
      hasOpenedOrClosed = true;
      level.detailsByRow.forEach(close);
    }
  }

  function openUnder(levelId: LevelId, rowIds: readonly RowId[]): void {
    if (rowIds.length === 0) return;
    const level = byId.get(levelId)!;
    let { detailsByRow } = level;
    for (const rowId of rowIds) {
      detailsByRow = detailsByRow.set(
        rowId,
        level.childLevels.map((name) => open(childPath(level.path, rowKey(rowId), name))),
      );
    }
    byId = byId.set(levelId, { ...level, detailsByRow });
  }

  function closeUnder(levelId: LevelId, rowIds: readonly RowId[]): void {
    if (rowIds.length === 0) return;
    const level = byId.get(levelId)!;
    let { detailsByRow } = level;
    for (const rowId of rowIds) {
      close(detailsByRow.get(rowId) ?? NO_DETAILS);
      detailsByRow = detailsByRow.delete(rowId);
    }
    byId = byId.set(levelId, { ...level, detailsByRow });
  }

  return {
    changes,
    open,
    openUnder,
    closeUnder,
    finish(): LevelsEdit {
      const revision = hasOpenedOrClosed ? openLevels.revision + 1 : openLevels.revision;
      return [{ ...openLevels, byId, nextId, revision }, changes];
    },
  };
}
