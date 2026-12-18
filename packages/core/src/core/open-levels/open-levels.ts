// Open levels: the levels that are open, and which rows show their detail levels.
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
//
// In this file: Types, then the functions others call (Constructors, Reads,
// Updates), then Internal, which only this file uses.

import {
  capabilitiesFor,
  childPath,
  createDetailsExpansion,
  createEntityRowId,
  detailsExpansionCandidates,
  isDetailsExpanded,
  pathLevelName,
  pathParent,
  PMap,
  rootPath,
  rowKey,
  withDetailsExpanded,
  type ColId,
  type DetailsDefaultExpanded,
  type DetailsExpansion,
  type LevelPath,
  type LevelId,
  type LevelRef,
  type LevelRow,
  type RowId,
  type RowKey,
} from "../shared";

// ============================================================================
// Types
// ============================================================================

/** Which levels are open. By convention, only the functions here read its fields or make a new one. */
export type OpenLevels = {
  readonly records: PMap<LevelId, LevelRecord>;
  /** The id of the next level to open. */
  readonly nextId: LevelId;
  /** Goes up whenever a level opens or closes. */
  readonly revision: number;
  /** Which rows of any level show their detail levels. */
  readonly expansion: DetailsExpansion;
  /** Fixed for the life of the grid. */
  readonly structure: GridStructure;
};

/** What others may know of one open level. */
export type OpenLevel = LevelRef & {
  /** Whether the data source has given its `DataSourceLevel`. Its rows can be fetched once that is received. */
  readonly dataSourceLevelStatus:
    | { readonly status: "pending" | "received" }
    | { readonly status: "failed"; readonly error: Error };
  /** Counts the times the data source was asked for it, so that asking again is different work. */
  readonly attempt: number;
};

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

export type LevelsChange =
  /** It opened, for a row of which a change is reported as well. */
  | { readonly kind: "opened"; readonly levelId: LevelId; readonly path: LevelPath }
  /** It closed, for a row that went or of which a change is reported as well. */
  | { readonly kind: "closed"; readonly levelId: LevelId; readonly path: LevelPath }
  /** Its `dataSourceLevelStatus` changed. `error` is why the data source could not give it, if it could not. */
  | { readonly kind: "dataSourceLevel"; readonly levelId: LevelId; readonly error?: Error }
  /** A row of it shows or hides its detail levels. */
  | { readonly kind: "details"; readonly levelId: LevelId; readonly rowId: RowId };

/** The next value, the same object when nothing changed, and what changed. */
export type LevelsTransition = readonly [OpenLevels, readonly LevelsChange[]];

/** What the levels under a level ask of its rows, which another module keeps. */
export type RowQuestions = {
  readonly rowCount: number;
  /** The ids of `candidates` that are listed, or with "all" of every row, in the order they are. */
  rowIdsAmong(candidates: readonly RowId[] | "all"): readonly RowId[];
  /** Whether a row can have levels under it. False for one that is not listed. */
  canExpandDetails(rowId: RowId): boolean;
};

// ============================================================================
// Constructors
// ============================================================================

/** The root level alone, waiting for its `DataSourceLevel`. */
export function create(structure: GridStructure, defaultDetailsExpanded: DetailsDefaultExpanded): OpenLevels {
  const draft = createOpenLevelsDraft({
    records: PMap.empty(),
    nextId: ROOT,
    revision: -1, // The root is there from the start, at revision 0.
    expansion: createDetailsExpansion(defaultDetailsExpanded),
    structure,
  });
  draft.open(rootPath(structure.rootLevel));
  return draft.finish()[0];
}

// ============================================================================
// Reads
// ============================================================================

/** The root level's id, which stays the same for the life of the grid. */
export function rootId(_openLevels: OpenLevels): LevelId {
  return ROOT;
}

/** Goes up whenever a level opens or closes. */
export function revision(openLevels: OpenLevels): number {
  return openLevels.revision;
}

/** The open level with `levelId`, or undefined when none is open. */
export function byId(openLevels: OpenLevels, levelId: LevelId): OpenLevel | undefined {
  return openLevels.records.get(levelId);
}

/** Every open level. Costs as much as there are of them. */
export function ids(openLevels: OpenLevels): readonly LevelId[] {
  const found: LevelId[] = [];
  openLevels.records.forEach((_level, id) => found.push(id));
  return found;
}

/** The open level at `path`, found by going down from the root, or undefined when none is open there. */
export function at(openLevels: OpenLevels, path: LevelPath): OpenLevel | undefined {
  return recordAt(openLevels, path);
}

/** Every level open under some rows of a level, or under "all" of them, at any depth. A row that is not there has none. */
export function under(
  openLevels: OpenLevels,
  levelId: LevelId,
  rowKeys: readonly RowKey[] | "all",
): readonly OpenLevel[] {
  const found: OpenLevel[] = [];
  const add = (details: readonly LevelRef[]) => {
    for (const { id } of details) {
      const record = openLevels.records.get(id)!;
      found.push(record);
      record.detailsByRow.forEach(add);
    }
  };
  const level = openLevels.records.get(levelId);
  if (rowKeys === "all") level?.detailsByRow.forEach(add);
  else {
    for (const key of rowKeys) {
      // The host names these, perhaps from rows the grid has yet to refuse. No row has an empty key.
      if (!level || typeof key !== "string" || key === "") continue;
      // Only an entity has levels under it, whichever kind of entity it is.
      add(level.detailsByRow.get(createEntityRowId(level.path, key)) ?? NO_DETAILS);
    }
  }
  return found;
}

/** Whether a row of a level has detail levels to show or hide. The one statement of the rule. */
export function canExpandDetails(openLevels: OpenLevels, levelId: LevelId, row: LevelRow): boolean {
  const record = openLevels.records.get(levelId);
  return record !== undefined && record.childLevels.length > 0 && capabilitiesFor(row.kind).expansion === "toggle";
}

/** The detail levels a row shows, in schema order, or null while they are collapsed. The same list for as long as they stay open. */
export function detailsOf(openLevels: OpenLevels, levelId: LevelId, rowId: RowId): readonly LevelRef[] | null {
  const { records, expansion } = openLevels;
  const level = records.get(levelId);
  if (!level || !isDetailsExpanded(expansion, level.path, rowId)) return null;
  return level.detailsByRow.get(rowId) ?? NO_DETAILS;
}

// ============================================================================
// Updates
// ============================================================================

/** Closes every level, the root too, for a grid that has ended. */
export function closeAll(openLevels: OpenLevels): OpenLevels {
  return { ...openLevels, records: PMap.empty(), expansion: createDetailsExpansion("none") };
}

/** The data source has given the `DataSourceLevel` that a level was waiting for. */
export function dataSourceLevelReceived(openLevels: OpenLevels, levelId: LevelId): LevelsTransition {
  return setDataSourceLevelStatus(openLevels, levelId, "pending", { status: "received" });
}

/** The data source could not give the `DataSourceLevel` that a level was waiting for. */
export function dataSourceLevelFailed(openLevels: OpenLevels, levelId: LevelId, error: Error): LevelsTransition {
  return setDataSourceLevelStatus(openLevels, levelId, "pending", { status: "failed", error });
}

/** Asks the data source once more for the `DataSourceLevel` of a level, after it failed. */
export function requestDataSourceLevelAgain(openLevels: OpenLevels, levelId: LevelId): LevelsTransition {
  return setDataSourceLevelStatus(openLevels, levelId, "failed", { status: "pending" });
}

/** Shows or hides the detail levels of a row that can have them, opening or closing them. */
export function setRowDetailsExpanded(
  openLevels: OpenLevels,
  levelId: LevelId,
  rowId: RowId,
  expanded: boolean,
): LevelsTransition {
  const level = openLevels.records.get(levelId);
  if (!level || isDetailsExpanded(openLevels.expansion, level.path, rowId) === expanded) return [openLevels, []];
  const expansion = withDetailsExpanded(openLevels.expansion, level.path, rowId, expanded);
  const draft = createOpenLevelsDraft({ ...openLevels, expansion });
  draft.changes.push({ kind: "details", levelId, rowId });
  if (expanded) draft.openUnder(levelId, [rowId]);
  else draft.closeUnder(levelId, [rowId]);
  return draft.finish();
}

/**
 * Brings the levels under a level in step with its rows after some came, went
 * or became another kind: closes those of rows that went or can have none now,
 * and opens those of rows that are expanded.
 */
export function followRows(openLevels: OpenLevels, levelId: LevelId, rows: RowQuestions): LevelsTransition {
  const { expansion } = openLevels;
  const level = openLevels.records.get(levelId);
  if (!level || level.childLevels.length === 0) return [openLevels, []];

  const ended: RowId[] = [];
  level.detailsByRow.forEach((_details, rowId) => {
    if (!rows.canExpandDetails(rowId)) ended.push(rowId);
  });
  const candidates = detailsExpansionCandidates(expansion, level.path, rows.rowCount);
  const opening = rows
    .rowIdsAmong(candidates)
    .filter(
      (rowId) =>
        !level.detailsByRow.has(rowId) && isDetailsExpanded(expansion, level.path, rowId) && rows.canExpandDetails(rowId),
    );
  if (ended.length === 0 && opening.length === 0) return [openLevels, []];

  const draft = createOpenLevelsDraft(openLevels);
  draft.closeUnder(levelId, ended);
  draft.openUnder(levelId, opening);
  return draft.finish();
}

// ============================================================================
// Internal
// ============================================================================

const ROOT: LevelId = 1;
const NO_DETAILS: readonly LevelRef[] = [];

type LevelRecord = OpenLevel & {
  /** The levels a row of this one can open, in schema order. */
  readonly childLevels: readonly string[];
  /** The open detail levels of each row that is expanded, in schema order. The same list for as long as they stay open. */
  readonly detailsByRow: PMap<RowId, readonly LevelRef[]>;
};

function recordAt(openLevels: OpenLevels, path: LevelPath): LevelRecord | undefined {
  const above = pathParent(path);
  if (above === null) {
    const root = openLevels.records.get(ROOT);
    return root?.path === path ? root : undefined;
  }
  // Only an entity has levels under it, whichever kind of entity it is.
  const rowId = createEntityRowId(above.parent, above.parentRowKey);
  const details = recordAt(openLevels, above.parent)?.detailsByRow.get(rowId);
  const detail = details?.find((each) => each.path === path);
  return detail && openLevels.records.get(detail.id);
}

function setDataSourceLevelStatus(
  openLevels: OpenLevels,
  levelId: LevelId,
  from: OpenLevel["dataSourceLevelStatus"]["status"],
  dataSourceLevelStatus: OpenLevel["dataSourceLevelStatus"],
): LevelsTransition {
  const level = openLevels.records.get(levelId);
  if (level?.dataSourceLevelStatus.status !== from) return [openLevels, []];
  const attempt = dataSourceLevelStatus.status === "pending" ? level.attempt + 1 : level.attempt;
  return [
    { ...openLevels, records: openLevels.records.set(levelId, { ...level, dataSourceLevelStatus, attempt }) },
    [
      {
        kind: "dataSourceLevel",
        levelId,
        ...(dataSourceLevelStatus.status === "failed" ? { error: dataSourceLevelStatus.error } : {}),
      },
    ],
  ];
}

/** Opens and closes levels on the way to the next `OpenLevels`, noting each. */
function createOpenLevelsDraft(openLevels: OpenLevels) {
  const { structure } = openLevels;
  let { records, nextId } = openLevels;
  const changes: LevelsChange[] = [];
  let hasOpenedOrClosed = false;

  function open(path: LevelPath): LevelRef {
    const ref: LevelRef = { id: nextId++, path };
    records = records.set(ref.id, {
      ...ref,
      dataSourceLevelStatus: { status: "pending" },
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
      const level = records.get(id);
      if (!level) continue;
      records = records.delete(id);
      changes.push({ kind: "closed", levelId: id, path });
      hasOpenedOrClosed = true;
      level.detailsByRow.forEach(close);
    }
  }

  function openUnder(levelId: LevelId, rowIds: readonly RowId[]): void {
    if (rowIds.length === 0) return;
    const level = records.get(levelId)!;
    let { detailsByRow } = level;
    for (const rowId of rowIds) {
      detailsByRow = detailsByRow.set(
        rowId,
        level.childLevels.map((name) => open(childPath(level.path, rowKey(rowId), name))),
      );
    }
    records = records.set(levelId, { ...level, detailsByRow });
  }

  function closeUnder(levelId: LevelId, rowIds: readonly RowId[]): void {
    if (rowIds.length === 0) return;
    const level = records.get(levelId)!;
    let { detailsByRow } = level;
    for (const rowId of rowIds) {
      close(detailsByRow.get(rowId) ?? NO_DETAILS);
      detailsByRow = detailsByRow.delete(rowId);
    }
    records = records.set(levelId, { ...level, detailsByRow });
  }

  return {
    changes,
    open,
    openUnder,
    closeUnder,
    finish(): LevelsTransition {
      return [
        { ...openLevels, records, nextId, revision: hasOpenedOrClosed ? openLevels.revision + 1 : openLevels.revision },
        changes,
      ];
    },
  };
}
