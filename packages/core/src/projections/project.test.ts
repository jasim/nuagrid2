import { describe, expect, it } from "vitest";
import {
  makeEntityRowId,
  rootPath,
  type DisplayedRows,
  type DisplayedRowSequence,
  type LevelRow,
  type RowId,
} from "../core/shared";
import {
  Invalidation,
  project,
  scopes,
  topics,
  type CellEditProjection,
  type ProjectableLevel,
  type ProjectableState,
} from "./index";

function isShallowEqual(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.is(a[k], b[k]));
}

const root = rootPath("orders");
const r1 = makeEntityRowId(root, "r1");
const r2 = makeEntityRowId(root, "r2");
const r3 = makeEntityRowId(root, "r3");

function makeRow(
  id: RowId,
  rowKey: string,
  columns: Record<string, unknown>,
  expanded?: boolean,
): LevelRow {
  return {
    kind: "record",
    id,
    selectable: true,
    columns,
    source: { rowKey, levelName: "orders", columns },
    ...(expanded === undefined
      ? {}
      : {
          tree: {
            depth: 0,
            parentId: null,
            childCount: 1,
            expanded,
            positionInSet: 1,
            setSize: 1,
            context: false,
          },
        }),
  };
}

function makeFixtureState(): ProjectableState {
  const row1 = makeRow(r1, "r1", { name: "Alpha", amount: 10, status: "open" }, true);
  const row2 = makeRow(r2, "r2", { name: "Beta", amount: 20, status: "closed" }, false);
  const row3 = makeRow(r3, "r3", { name: "Gamma", amount: 30, status: "open" });

  const displayed: DisplayedRows = {
    rows: [row1, row2, row3],
    rowIndexById: new Map([
      [r1, 0],
      [r2, 1],
      [r3, 2],
    ]),
  };
  const sequence: DisplayedRowSequence = {
    rows: [
      { id: r1, kind: "record" },
      { id: r2, kind: "record" },
      { id: r3, kind: "record" },
    ],
  };

  const edit: CellEditProjection = { id: 7, start: { trigger: "enter" } };
  const detailsForR1 = [2] as const;

  const level1: ProjectableLevel = {
    status: "ready",
    error: undefined,
    abilities: {
      canWrite: true,
      canSort: true,
      canFilter: false,
      canGroup: false,
      canPage: false,
    },
    query: { sort: [{ colId: "name", direction: "asc" }] },
    shownSort: [{ colId: "name", direction: "asc" }],
    totalCount: 3,
    updating: false,
    epoch: 1,
    displayed,
    sequence,
    colIndexById: new Map([
      ["name", 0],
      ["amount", 1],
      ["status", 2],
    ]),
    rowSelection: new Set([r2]),
    cellRange: {
      anchor: { row: r2, col: "status" },
      head: { row: r1, col: "amount" },
    },
    renderKeys: new Map([[r1, makeEntityRowId(root, "draft-1")]]),
    detailsExpanded: new Set([r1]),
    childrenByRow: new Map([[r1, detailsForR1]]),
    rowWrites: new Map([[r2, { status: "pending" }]]),
    cellWrites: new Map([
      [r1, new Map([["amount", { status: "rejected", reason: "invalid" }]])],
    ]),
  };

  return {
    life: "live",
    rootLevel: 1,
    hasUnsavedWork: true,
    levelsRevision: 4,
    cursor: {
      at: "cell",
      level: 1,
      row: r1,
      col: "name",
      edit,
      activeRowSelection: new Set([r1]),
    },
    levels: new Map([[1, level1]]),
  };
}

describe("projections/project", () => {
  it("projects grid, levels, cursor, and level topics accurately", () => {
    const state = makeFixtureState();

    expect(project(state, topics.grid())).toEqual({
      life: "live",
      rootLevel: 1,
      hasUnsavedWork: true,
    });
    expect(project(state, topics.levels())).toEqual({ revision: 4 });
    expect(project(state, topics.cursor())).toEqual({
      at: "cell",
      level: 1,
      row: r1,
      col: "name",
      edit: 7,
    });

    const levelProjection = project(state, topics.level(1));
    expect(levelProjection).toMatchObject({
      status: "ready",
      rowCount: 3,
      totalCount: 3,
      updating: false,
      epoch: 1,
      hasCursor: true,
    });

    // Cursor "none" returns a stable singleton; cursor "row" omits col and edit.
    const noneState: ProjectableState = { ...state, cursor: { at: "none" } };
    expect(project(noneState, topics.cursor())).toBe(
      project(noneState, topics.cursor()),
    );
    const rowCursorState: ProjectableState = {
      ...state,
      cursor: {
        at: "row",
        level: 1,
        row: r2,
        activeRowSelection: new Set([r2]),
      },
    };
    expect(project(rowCursorState, topics.cursor())).toEqual({
      at: "row",
      level: 1,
      row: r2,
    });
  });

  it("projects sequence, rows, selection, row, rowData, and cell topics with stable references", () => {
    const state = makeFixtureState();
    const level1 = state.levels.get(1)!;

    expect(project(state, topics.sequence(1))).toBe(level1.sequence);
    expect(project(state, topics.rows(1))).toBe(level1.displayed);
    expect(project(state, topics.selection(1))).toEqual({
      rows: level1.rowSelection,
      range: level1.cellRange,
    });

    const row1 = project(state, topics.row(1, r1));
    expect(row1).toEqual({
      row: level1.displayed.rows[0],
      renderKey: makeEntityRowId(root, "draft-1"),
      expanded: true,
      detailsExpanded: true,
      details: level1.childrenByRow.get(r1),
      selected: false,
      cursor: "cell",
      write: undefined,
      updating: false,
    });
    expect(project(state, topics.rowData(1, r1))).toBe(
      level1.displayed.rows[0]!.columns,
    );

    // Reverse range (anchor r2/status -> head r1/amount) covers rows r1..r2 and cols amount..status.
    expect(project(state, topics.cell(1, r1, "name"))).toEqual({
      value: "Alpha",
      write: undefined,
      isCursor: true,
      inRange: false,
      edit: state.cursor.at === "cell" ? state.cursor.edit : null,
    });
    expect(project(state, topics.cell(1, r1, "amount"))).toEqual({
      value: 10,
      write: { status: "rejected", reason: "invalid" },
      isCursor: false,
      inRange: true,
      edit: null,
    });
    expect(project(state, topics.cell(1, r2, "status"))?.inRange).toBe(true);
    expect(project(state, topics.cell(1, r3, "amount"))?.inRange).toBe(false);

    // Repeated projections have identical nested field references (shallow-equal).
    expect(
      isShallowEqual(
        project(state, topics.row(1, r1)),
        project(state, topics.row(1, r1)),
      ),
    ).toBe(true);
    expect(
      isShallowEqual(
        project(state, topics.row(1, r2)),
        project(state, topics.row(1, r2)),
      ),
    ).toBe(true);
    expect(
      isShallowEqual(
        project(state, topics.cell(1, r1, "name")),
        project(state, topics.cell(1, r1, "name")),
      ),
    ).toBe(true);
  });

  it("supports rowSelectionFollowsActiveRow without allocating fresh Sets", () => {
    const base = makeFixtureState();
    const level1 = base.levels.get(1)!;
    const state: ProjectableState = {
      ...base,
      levels: new Map([[1, { ...level1, rowSelectionFollowsActiveRow: true }]]),
    };

    const selA = project(state, topics.selection(1));
    const selB = project(state, topics.selection(1));
    expect(selA?.rows.has(r1)).toBe(true);
    expect(selA?.rows.has(r2)).toBe(false);
    expect(selA?.rows).toBe(selB?.rows);
    expect(project(state, topics.row(1, r1))?.selected).toBe(true);
    expect(project(state, topics.row(1, r2))?.selected).toBe(false);
  });

  it("returns undefined for missing levels or rows instead of throwing", () => {
    const state = makeFixtureState();
    const missingRow = makeEntityRowId(root, "does-not-exist");

    expect(project(state, topics.level(99))).toBeUndefined();
    expect(project(state, topics.sequence(99))).toBeUndefined();
    expect(project(state, topics.rows(99))).toBeUndefined();
    expect(project(state, topics.selection(99))).toBeUndefined();
    expect(project(state, topics.row(99, r1))).toBeUndefined();
    expect(project(state, topics.row(1, missingRow))).toBeUndefined();
    expect(project(state, topics.rowData(1, missingRow))).toBeUndefined();
    expect(project(state, topics.cell(1, missingRow, "name"))).toBeUndefined();
  });
});

describe("Invalidation.union and Invalidation.covers", () => {
  it("combines scopes across reports and reports coverage accurately", () => {
    const a = Invalidation.of(
      topics.grid(),
      topics.selection(1),
      topics.row(1, r1),
      topics.cell(1, r1, "name"),
      topics.level(2),
    );
    const b = Invalidation.of(
      topics.cursor(),
      topics.rows(1),
      topics.rowData(1, r1),
      topics.cell(1, r1, "amount"),
      scopes.levelAll(2),
    );

    const merged = Invalidation.union([a, Invalidation.none, b]);

    expect(Invalidation.covers(merged, topics.grid())).toBe(true);
    expect(Invalidation.covers(merged, topics.levels())).toBe(false);
    expect(Invalidation.covers(merged, topics.cursor())).toBe(true);

    expect(Invalidation.covers(merged, topics.selection(1))).toBe(true);
    expect(Invalidation.covers(merged, topics.rows(1))).toBe(true);
    expect(Invalidation.covers(merged, topics.sequence(1))).toBe(false);
    expect(Invalidation.covers(merged, topics.row(1, r1))).toBe(true);
    expect(Invalidation.covers(merged, topics.rowData(1, r1))).toBe(true);
    expect(Invalidation.covers(merged, topics.cell(1, r1, "name"))).toBe(true);
    expect(Invalidation.covers(merged, topics.cell(1, r1, "amount"))).toBe(true);
    expect(Invalidation.covers(merged, topics.cell(1, r1, "other"))).toBe(false);
    expect(Invalidation.covers(merged, topics.row(1, r2))).toBe(false);

    // levelAll(2) covers every topic in level 2.
    expect(Invalidation.covers(merged, topics.level(2))).toBe(true);
    expect(Invalidation.covers(merged, topics.row(2, r1))).toBe(true);
    expect(Invalidation.covers(merged, topics.rowData(2, r2))).toBe(true);
    expect(Invalidation.covers(merged, topics.cell(2, r2, "name"))).toBe(true);
  });

  it("treats everyRow as covering row topics only (not rowData)", () => {
    const report = Invalidation.of(scopes.everyRow(1));
    expect(Invalidation.covers(report, topics.row(1, r1))).toBe(true);
    expect(Invalidation.covers(report, topics.row(1, r2))).toBe(true);
    expect(Invalidation.covers(report, topics.rowData(1, r1))).toBe(false);
    expect(Invalidation.covers(report, topics.cell(1, r1, "name"))).toBe(false);
    expect(Invalidation.covers(report, topics.row(2, r1))).toBe(false);
  });
});
