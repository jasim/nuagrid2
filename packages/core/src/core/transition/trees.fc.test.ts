import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { keyCommand, structure } from "../../../testing/customers-and-orders";
import { brokenLaws } from "../../../testing/laws";
import { createModelSource } from "../../../testing/model-source";
import { advanceSession, createSession, foldSession, type Session, type SessionStep } from "../../../testing/session";
import { Cursor } from "../cursor";
import { DataSync } from "../data-sync";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { Expansion, LevelPath, RowId, type RowNode } from "../shared";
import type { GridCommand, GridState } from "./index";

// Trees of customers with trees of orders under them, each order with lines, and a
// heading among the rows of each. What
// `brokenLaws` holds after every step includes the plain reading of the depths that
// says which rows are listed, that the cursor's row is one of them, and that a level
// which is mounted and stale has a fetch out.

const customers = LevelPath.root("customers");
const KEYS = ["A", "B", "C", "D", "E", "F"];

const line = (rowKey: string): RowNode => ({ rowKey, levelName: "lines", values: { sku: rowKey, qty: 1 } });
type Row = { readonly key: string; readonly depth: number };
/** F is a heading, which has no detail levels, cannot be written or removed, and is one control for the keys. */
const headingPart = (key: string): Partial<RowNode> =>
  key === "F" ? { kind: "group-header", group: { colId: "status", key, label: key, count: 1 } } : {};
const orderOf = ({ key, depth }: Row): RowNode => ({
  rowKey: key,
  levelName: "orders",
  depth,
  values: { total: 1, status: "Open" },
  childLevels: { lines: [line("a")] },
  ...headingPart(key),
});
const customerOf = ({ key, depth }: Row, orders: readonly Row[]): RowNode => ({
  rowKey: key,
  levelName: "customers",
  depth,
  values: { name: key, city: "Kochi" },
  childLevels: { orders: orders.map(orderOf) },
  ...headingPart(key),
});

/** Some of the rows in any order, each at any depth: a row may leave, move, and come under another. */
const generatedRows: fc.Arbitrary<readonly Row[]> = fc
  .shuffledSubarray(KEYS, { minLength: 2 })
  .chain((keys) => fc.tuple(...keys.map((key) => fc.record({ key: fc.constant(key), depth: fc.nat(3) }))));

type Step =
  | { readonly do: "answer"; readonly pick: number }
  | { readonly do: "answerAll" }
  | { readonly do: "rowsChanged"; readonly levelPick: number; readonly rows: readonly Row[] }
  | { readonly do: "markStale"; readonly levelPick: number }
  | {
      readonly do: "setRowExpanded" | "setDetailsExpanded";
      readonly levelPick: number;
      readonly rowPick: number;
      readonly isExpanded: boolean;
    }
  | { readonly do: "setAllRowsExpanded"; readonly levelPick: number | null; readonly areExpanded: boolean }
  /** The cursor goes to a listed row of a shown level, on a cell or on the whole row, and may open an editor there with something typed in it. */
  | {
      readonly do: "goTo";
      readonly levelPick: number;
      readonly rowPick: number;
      readonly on: "row" | "cell" | "openEditor";
    }
  | { readonly do: "removeRow"; readonly levelPick: number; readonly rowPick: number }
  | { readonly do: "key"; readonly key: string };

/** Most often the root. */
const levelPick = fc.oneof(fc.constant(0), fc.nat(5));
const rowPick = fc.nat(7);
const goTo = fc.record({
  do: fc.constant("goTo" as const),
  levelPick,
  rowPick,
  on: fc.constantFrom("row" as const, "cell" as const, "openEditor" as const),
});
const rowsChanged = fc.record({ do: fc.constant("rowsChanged" as const), levelPick, rows: generatedRows });
const setAllRowsExpanded = fc.record({
  do: fc.constant("setAllRowsExpanded" as const),
  levelPick: fc.option(levelPick),
  areExpanded: fc.boolean(),
});
const generatedStep: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant("answer" as const), pick: fc.nat(5) }) },
  { weight: 5, arbitrary: fc.constant<Step>({ do: "answerAll" }) },
  { weight: 4, arbitrary: rowsChanged },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("markStale" as const), levelPick }) },
  {
    weight: 10,
    arbitrary: fc.record({
      do: fc.constantFrom("setRowExpanded" as const, "setRowExpanded" as const, "setDetailsExpanded" as const),
      levelPick,
      rowPick,
      isExpanded: fc.boolean(),
    }),
  },
  { weight: 3, arbitrary: setAllRowsExpanded },
  { weight: 4, arbitrary: goTo },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("removeRow" as const), levelPick, rowPick }) },
  {
    weight: 3,
    arbitrary: fc
      .constantFrom(" ", "Enter", "ArrowLeft", "ArrowRight", "ArrowDown")
      .map((key) => ({ do: "key" as const, key })),
  },
);

/** The cursor goes somewhere, and then what may hide its row or take it away happens, which single steps seldom line up. */
const generatedSteps: fc.Arbitrary<readonly Step[]> = fc
  .array(
    fc.oneof(
      { weight: 4, arbitrary: generatedStep.map((step): readonly Step[] => [step]) },
      {
        weight: 1,
        arbitrary: fc
          .tuple(goTo, rowsChanged)
          .map(([to, changed]): readonly Step[] => [to, { ...changed, levelPick: 0 }, { do: "answerAll" }]),
      },
      { weight: 1, arbitrary: fc.tuple(goTo, setAllRowsExpanded) },
    ),
    { minLength: 8, maxLength: 25, size: "max" },
  )
  .map((steps) => steps.flat());

const pickOf = <Value>(values: readonly Value[], pick: number): Value | undefined => values[pick % values.length];
/** The open levels, the root first. */
const levelsOf = (state: GridState) =>
  [...OpenLevels.paths(state.openLevels)].sort(
    (a, b) => LevelPath.edges(a).length - LevelPath.edges(b).length || (a < b ? -1 : 1),
  );
const rowIdsAt = (rows: ListedRows) => ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id }) => id);
const loadedAt = (state: GridState, path: LevelPath) =>
  rowIdsAt(ListedRows.listEveryLoadedRow(state.rowsByLevel.get(path)!));
const listedAt = (state: GridState, path: LevelPath) => rowIdsAt(state.rowsByLevel.get(path)!);

/** The steps of the session that `step` means in `state`: none when what it names is not there. */
function stepsOf(session: Session, step: Step): readonly SessionStep[] {
  const { state } = session;
  const command = (each: GridCommand): SessionStep => ({ kind: "command", command: each });
  const path = "levelPick" in step && step.levelPick !== null ? pickOf(levelsOf(state), step.levelPick)! : customers;
  switch (step.do) {
    case "answer":
      return [{ kind: "answer", effectIndex: step.pick }];
    case "answerAll":
      return Array.from({ length: 12 }, () => ({ kind: "answer" }));
    case "rowsChanged": {
      if (LevelPath.levelName(path) === "lines") return [];
      const nodes = step.rows.map((row) =>
        LevelPath.levelName(path) === "orders" ? orderOf(row) : customerOf(row, step.rows),
      );
      return [{ kind: "rowsChanged", path, nodes }];
    }
    case "markStale":
      return [command({ do: "refetchWhenShown", path })];
    case "setRowExpanded":
    case "setDetailsExpanded": {
      const rowId = pickOf(loadedAt(state, path), step.rowPick);
      return rowId ? [command({ do: step.do, rowId, isExpanded: step.isExpanded })] : [];
    }
    case "setAllRowsExpanded":
      return [command({ do: step.do, path: step.levelPick === null ? null : path, areExpanded: step.areExpanded })];
    case "goTo": {
      const rowId = pickOf(listedAt(state, path), step.rowPick);
      if (!rowId) return [];
      const colId = structure.levels[LevelPath.levelName(path)].columns[0].id;
      if (step.on !== "openEditor")
        return [command({ do: "moveCursor", to: step.on === "row" ? { rowId } : { rowId, colId } })];
      const opened = advanceSession(
        session,
        command({ do: "openEdit", at: { rowId, colId }, start: { kind: "enter" } }),
      ).state;
      const edit = Cursor.editOf(opened.cursor);
      return [
        command({ do: "openEdit", at: { rowId, colId }, start: { kind: "enter" } }),
        ...(edit
          ? [
              command({
                do: "reportEditValue",
                editId: edit.opened.editId,
                report: { kind: "value", value: "typed" },
              }),
            ]
          : []),
      ];
    }
    case "removeRow": {
      const rowId = pickOf(loadedAt(state, path), step.rowPick);
      return rowId ? [command({ do: "removeRows", path, rowKeys: [RowId.rowKey(rowId)] })] : [];
    }
    case "key":
      return [command(keyCommand(step.key))];
  }
}

/** The rows above `rowId` on the way from the root, and then it. */
function rowsFromRoot(rowId: RowId): readonly RowId[] {
  const master = RowId.masterOf(RowId.levelPath(rowId));
  return master === null ? [rowId] : [...rowsFromRoot(master), rowId];
}

/**
 * Where an answer is to leave the cursor when it takes its row, or a row above it: on the next row that is there still, in
 * the order of the rows that were loaded, or else the one before; and if a collapsed row hides that one, on the row that
 * hides it. Undefined when no such row went, or it was a new row, which may have been saved under another id.
 */
function cursorAfterRowWent(before: GridState, after: GridState): RowId | undefined {
  const location = Cursor.locationOf(before.cursor);
  if (location.at === "none") return undefined;
  for (const rowId of rowsFromRoot(location.rowId)) {
    const path = RowId.levelPath(rowId);
    const [loadedBefore, loadedAfter] = [loadedAt(before, path), loadedAt(after, path)];
    if (loadedAfter.includes(rowId)) continue;
    if (ListedRows.byId(before.rowsByLevel.get(path)!, rowId)!.kind === "draft") return undefined;
    const position = loadedBefore.indexOf(rowId);
    const next = [...loadedBefore.slice(position + 1), ...loadedBefore.slice(0, position).reverse()].find((each) =>
      loadedAfter.includes(each),
    )!;
    const listed = listedAt(after, path);
    return loadedAfter
      .slice(0, loadedAfter.indexOf(next) + 1)
      .reverse()
      .find((each) => listed.includes(each));
  }
  return undefined;
}

/** Where a collapse is to leave the cursor: on the nearest listed row above the outermost of its row and those above it that is not listed, or where it was. */
function cursorAfterCollapse(before: GridState, after: GridState): RowId | undefined {
  const location = Cursor.locationOf(before.cursor);
  if (location.at === "none") return undefined;
  for (const rowId of rowsFromRoot(location.rowId)) {
    const listed = listedAt(after, RowId.levelPath(rowId));
    if (listed.includes(rowId)) continue;
    const loaded = loadedAt(before, RowId.levelPath(rowId));
    return loaded
      .slice(0, loaded.indexOf(rowId))
      .reverse()
      .find((above) => listed.includes(above));
  }
  return location.rowId;
}

/** Whether a row above the level, on the way to the root, is listed only for the cursor. */
function isUnderRowListedForCursor(state: GridState, path: LevelPath): boolean {
  const master = RowId.masterOf(path);
  if (master === null) return false;
  const masterPath = RowId.levelPath(master);
  return (
    ListedRows.rowKeyListedForCursor(state.rowsByLevel.get(masterPath)!) === RowId.rowKey(master) ||
    isUnderRowListedForCursor(state, masterPath)
  );
}

const fetchesOut = (state: GridState) => levelsOf(state).filter((path) => DataSync.fetchOut(state.sync, path));

describe("levels whose rows stand under one another, over generated sessions", () => {
  it("list the rows that no collapsed one hides, keep the cursor on one of them and what is typed in its cell, and fetch what is stale once it is shown, and only then", () => {
    const seen = {
      collapsesThatMovedTheCursor: 0,
      rowsThatWentUnderTheCursor: 0,
      rowsListedForTheCursor: 0,
      answersThatExpanded: 0,
      statesWithHiddenRows: 0,
      fetchesByExpanding: 0,
    };
    fc.assert(
      fc.property(
        generatedRows,
        generatedRows,
        fc.boolean(),
        fc.boolean(),
        generatedSteps,
        (roots, orders, areDetailsExpanded, areRowsExpanded, steps) => {
          const source = createModelSource(
            roots.map((row) => customerOf(row, orders)),
            { writableLevelNames: ["customers", "orders"] },
          );
          let session = foldSession(createSession(structure, areDetailsExpanded, source, areRowsExpanded), [
            { kind: "answer" },
          ]);
          for (const generated of steps) {
            for (const step of stepsOf(session, generated)) {
              const { state: before } = session;
              const transitionCount = session.transitions.length;
              session = advanceSession(session, step);
              if (session.transitions.length === transitionCount) continue;
              const { input, made } = session.transitions.at(-1)!;
              const when = JSON.stringify(generated);
              expect(brokenLaws(before, input, made), when).toEqual([]);

              const { state: after } = made;
              const cursorAfter = Cursor.locationOf(after.cursor);
              const rowIdAfter = cursorAfter.at === "none" ? undefined : cursorAfter.rowId;
              if (after.rowExpansion !== before.rowExpansion && input.kind === "result") seen.answersThatExpanded++;
              const rowIdInstead = input.kind === "result" ? cursorAfterRowWent(before, after) : undefined;
              if (rowIdInstead) {
                expect(rowIdAfter, when).toBe(rowIdInstead);
                // Nothing is expanded for a row that the cursor was not on.
                expect(after.rowExpansion, when).toBe(before.rowExpansion);
                seen.rowsThatWentUnderTheCursor++;
              }
              const isListedForCursor = (path: LevelPath) =>
                ListedRows.rowKeyListedForCursor(after.rowsByLevel.get(path)!) !== null;
              if (levelsOf(after).some(isListedForCursor)) seen.rowsListedForTheCursor++;
              if (levelsOf(after).some((path) => ListedRows.hasHiddenRows(after.rowsByLevel.get(path)!)))
                seen.statesWithHiddenRows++;
              // A row listed only for the cursor goes when the cursor leaves it, and may have been above the row the cursor
              // goes to: that one is then under another, which is expanded if it is collapsed.
              const isExpandedForCursor =
                rowIdAfter !== undefined &&
                levelsOf(before).some((path) => ListedRows.rowKeyListedForCursor(before.rowsByLevel.get(path)!)) &&
                rowsFromRoot(rowIdAfter).some((rowId) =>
                  ListedRows.rowIdsAbove(after.rowsByLevel.get(RowId.levelPath(rowId))!, rowId).some(
                    (above) => !Expansion.isExpanded(before.rowExpansion, above),
                  ),
                );
              if (input.kind === "command" && after.rowExpansion !== before.rowExpansion && !isExpandedForCursor) {
                expect(rowIdAfter, when).toBe(cursorAfterCollapse(before, after));
                const location = Cursor.locationOf(before.cursor);
                if (location.at !== "none" && rowIdAfter !== location.rowId) seen.collapsesThatMovedTheCursor++;
                // Expanding fetches what it shows. Whatever a collapse or an expand hides or shows, no level closes, but for
                // those under a row that was listed only for the cursor, when a collapse takes the cursor from it.
                const levelsKept = levelsOf(before).filter((path) => !isUnderRowListedForCursor(before, path));
                const hasListedMore = levelsOf(before).some(
                  (path) => after.rowsByLevel.has(path) && listedAt(after, path).length > listedAt(before, path).length,
                );
                const fetched = fetchesOut(after).filter((path) => !fetchesOut(before).includes(path));
                if (!hasListedMore) expect(fetched, when).toEqual([]);
                seen.fetchesByExpanding += fetched.length;
                expect(levelsOf(after), when).toEqual(expect.arrayContaining(levelsKept));
              }
            }
          }
        },
      ),
      { numRuns: 400 },
    );
    // The sessions went where they were meant to.
    for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(20);
  }, 240_000);
});
