import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createModelSource } from "../../../testing/model-source";
import { advanceSession, createSession, type Session, type SessionStep } from "../../../testing/session";
import { select, topics } from "../../selectors";
import { DataSync } from "../data-sync";
import { ListedRows } from "../listed-rows";
import { OpenLevels, type GridStructure, type MountedRange } from "../open-levels";
import { LevelPath, RowId, type RowNode } from "../shared";
import type { GridState } from "./index";

// Orders with lines with shipments, in a grid that is told which rows are mounted. The judge keeps the reports itself
// and walks down from the orders, through each mounted row that is expanded, for the levels that must be up to date.

const structure: GridStructure = {
  rootLevelName: "orders",
  levels: {
    orders: { columns: [{ id: "name" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "name" }], childLevels: ["shipments"] },
    shipments: { columns: [{ id: "name" }], childLevels: [] },
  },
};
const orders = LevelPath.root("orders");
const node = (levelName: string, rowKey: string, childLevels: RowNode["childLevels"] = {}, depth = 0): RowNode => ({
  rowKey,
  levelName,
  depth,
  values: { name: rowKey },
  childLevels,
});
const lines = ["a", "b"].map((key) => node("lines", key, { shipments: [node("shipments", "s")] }));
const ORDER_KEYS = ["1", "2", "3", "4", "5", "6"];
const nodesOf = (keys: readonly string[], underKey: string | undefined) =>
  keys.map((key, index) => node("orders", key, { lines }, key === underKey && index > 0 ? 1 : 0));
const source = createModelSource(nodesOf(ORDER_KEYS, "2"));

type Step =
  | { readonly do: "report"; readonly levelPick: number; readonly rows: MountedRange }
  | {
      readonly do: "setDetailsExpanded" | "setRowExpanded";
      readonly levelPick: number;
      readonly rowPick: number;
      readonly isExpanded: boolean;
    }
  | { readonly do: "setAllDetailsExpanded"; readonly areExpanded: boolean }
  /** Some of the orders come in another order, one of them perhaps under the one before it. */
  | { readonly do: "sort"; readonly keys: readonly string[]; readonly underKey: string }
  | { readonly do: "refetchWhenShown" | "refetchImmediate"; readonly levelPick: number }
  /** Counted from the oldest that is out or cancelled, or from the newest, so that a late answer and a sort's both come often. */
  | { readonly do: "answer"; readonly pick: number; readonly isFromNewest: boolean; readonly isFailure: boolean };

const picks = { levelPick: fc.nat(12), rowPick: fc.nat(6) };
const generatedStep: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constant("report" as const),
      levelPick: fc.oneof(fc.constant(0), fc.nat(12)),
      rows: fc.tuple(fc.nat(6), fc.nat(3)).map(([from, length]) => ({ from, to: from + length })),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constantFrom("setDetailsExpanded" as const, "setRowExpanded" as const),
      ...picks,
      isExpanded: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("setAllDetailsExpanded" as const), areExpanded: fc.boolean() }) },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant("sort" as const),
      keys: fc.shuffledSubarray(ORDER_KEYS, { minLength: 3 }),
      underKey: fc.constantFrom(...ORDER_KEYS),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constantFrom("refetchWhenShown" as const, "refetchImmediate" as const),
      levelPick: picks.levelPick,
    }),
  },
  {
    weight: 8,
    arbitrary: fc.record({
      do: fc.constant("answer" as const),
      pick: fc.nat(3),
      isFromNewest: fc.boolean(),
      isFailure: fc.integer({ min: 0, max: 5 }).map((number) => number === 0),
    }),
  },
);

const rowIdsOf = (state: GridState, path: LevelPath) => {
  const sequence = select(state, topics.rowSequence(path));
  return sequence ? ListedRows.referencesBetween(sequence, 0, Infinity).map(({ id }) => id) : [];
};

/** The step as an input of the session, or undefined when it picked a row of a level that has none, or an answer when none is out. */
function sessionStepOf({ state, out }: Session, step: Step): SessionStep | undefined {
  const paths = OpenLevels.paths(state.openLevels);
  const pathAt = (pick: number) => paths[pick % paths.length];
  switch (step.do) {
    case "report":
      return { kind: "command", command: { do: "setMountedRows", path: pathAt(step.levelPick), rows: step.rows } };
    case "setDetailsExpanded":
    case "setRowExpanded": {
      const rowIds = rowIdsOf(state, pathAt(step.levelPick));
      const rowId = rowIds[step.rowPick % rowIds.length];
      return rowId && { kind: "command", command: { do: step.do, rowId, isExpanded: step.isExpanded } };
    }
    case "setAllDetailsExpanded":
      return { kind: "command", command: { do: step.do, path: null, areExpanded: step.areExpanded } };
    case "sort":
      return { kind: "rowsChanged", path: orders, nodes: nodesOf(step.keys, step.underKey) };
    case "refetchWhenShown":
    case "refetchImmediate":
      return { kind: "command", command: { do: step.do, path: pathAt(step.levelPick) } };
    case "answer":
      if (out.length === 0) return undefined;
      return {
        kind: "answer",
        effectIndex: step.isFromNewest ? Math.max(0, out.length - 1 - step.pick) : step.pick % out.length,
        isFailure: step.isFailure,
      };
  }
}

/** The levels under expanded rows that are all mounted, by `reports`. A level nobody reported has no mounted row. */
function mountedPaths(state: GridState, reports: ReadonlyMap<LevelPath, MountedRange>): ReadonlySet<LevelPath> {
  const found = new Set<LevelPath>();
  const visit = (path: LevelPath): void => {
    found.add(path);
    const { from, to } = reports.get(path) ?? { from: 0, to: 0 };
    for (const rowId of rowIdsOf(state, path).slice(from, to)) {
      const row = select(state, topics.row(rowId))!;
      if (!row.canExpandDetails || !row.isDetailsExpanded) continue;
      for (const childLevelName of structure.levels[LevelPath.levelName(path)].childLevels)
        visit(LevelPath.child(path, RowId.rowKey(rowId), childLevelName));
    }
  };
  visit(orders);
  return found;
}

type FetchOut = NonNullable<ReturnType<typeof DataSync.fetchOut>>;
const fetchesOf = (state: GridState): ReadonlyMap<LevelPath, FetchOut> =>
  new Map(
    OpenLevels.paths(state.openLevels).flatMap((path) => {
      const out = DataSync.fetchOut(state.sync, path);
      return out ? [[path, out] as const] : [];
    }),
  );
const isAwaited = ({ promiseIds }: FetchOut) => promiseIds.length > 0;

/**
 * Checks what `step` made of the fetches that are out. `answeredPath` is the level whose fetch it answered. Returns the
 * levels whose fetch a report gave up and that were not asked for since, given those before the step.
 */
function checkFetches(
  before: Session,
  after: Session,
  step: Step,
  answeredPath: LevelPath | undefined,
  reports: ReadonlyMap<LevelPath, MountedRange>[],
  givenUpBefore: ReadonlySet<LevelPath>,
): ReadonlySet<LevelPath> {
  const [reportsBefore, reportsAfter] = reports;
  const mountedBefore = mountedPaths(before.state, reportsBefore);
  const mountedAfter = mountedPaths(after.state, reportsAfter);
  const [outBefore, outAfter] = [fetchesOf(before.state), fetchesOf(after.state)];
  const ticketsOut = new Set<number>();
  after.state.effects.forEach((effect) => effect.kind === "fetch" && ticketsOut.add(effect.stamp));

  for (const path of mountedAfter) {
    expect(OpenLevels.isOpen(after.state.openLevels, path), "a mounted level is open").toBe(true);
    // `fetchStale` changes a level only when it is out of date and has no request.
    expect(DataSync.fetchStale(after.state.sync, path).sync, "a mounted level is not left out of date").toBe(
      after.state.sync,
    );
  }
  for (const [path, out] of outAfter) {
    if (mountedAfter.has(path) || isAwaited(out)) continue;
    // So it was asked for while its rows were mounted, and has not been given up since.
    expect(outBefore.get(path)?.stamp, "nothing is asked for a level that is not mounted").toBe(out.stamp);
    if (step.do === "report") expect(mountedBefore.has(path), "a report gives up what it scrolled past").toBe(false);
  }
  if (step.do !== "refetchImmediate") {
    for (const [path, out] of outBefore) {
      if (path === answeredPath || !OpenLevels.isOpen(after.state.openLevels, path)) continue;
      const isScrolledPast = step.do === "report" && mountedBefore.has(path) && !mountedAfter.has(path);
      if (isScrolledPast && !isAwaited(out)) continue;
      expect(outAfter.get(path)?.stamp, "every other request finishes").toBe(out.stamp);
    }
  }
  expect(ticketsOut, "the effects are the fetches").toEqual(new Set([...outAfter.values()].map(({ stamp }) => stamp)));

  // Read from the requests alone, because the mark that `fetchStale` goes by is the code's own.
  const givenUp = new Set(givenUpBefore);
  if (step.do === "report") for (const path of outBefore.keys()) givenUp.add(path);
  for (const path of givenUp)
    if (outAfter.has(path) || !OpenLevels.isOpen(after.state.openLevels, path)) givenUp.delete(path);
  for (const path of givenUp)
    expect(mountedAfter.has(path), "a mounted level that was given up is asked again").toBe(false);
  return givenUp;
}

describe("the fetches of a grid that is told which rows are mounted", () => {
  it("keep each mounted level up to date, and none is out for a level that was scrolled past", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.array(generatedStep, { maxLength: 40, size: "max" }),
        (areDetailsExpanded, steps) => {
          let session = createSession(structure, areDetailsExpanded, source, true, "reported");
          let reports: ReadonlyMap<LevelPath, MountedRange> = new Map();
          let givenUp: ReadonlySet<LevelPath> = new Set();
          for (const step of [{ do: "answer", pick: 0, isFromNewest: false, isFailure: false } as const, ...steps]) {
            const input = sessionStepOf(session, step);
            if (!input) continue;
            const answered = input.kind === "answer" ? session.out[input.effectIndex!] : undefined;
            const after = advanceSession(session, input);
            // A level that closed is opened again with no mounted row.
            const reportsAfter = new Map(
              [...reports].filter(([path]) => OpenLevels.isOpen(after.state.openLevels, path)),
            );
            if (input.kind === "command" && input.command.do === "setMountedRows")
              reportsAfter.set(input.command.path, input.command.rows);

            // The late answer to a request that was given up is not the answer to the one that is out now.
            const isInTime = answered !== undefined && session.state.effects.get(answered.ticket) !== undefined;
            if (answered && !isInTime) expect(after.state, "a late answer changes nothing").toBe(session.state);
            const answeredPath = isInTime && answered.effect.kind === "fetch" ? answered.effect.path : undefined;
            givenUp = checkFetches(session, after, step, answeredPath, [reports, reportsAfter], givenUp);
            session = after;
            reports = reportsAfter;
          }
        },
      ),
      { numRuns: 2000 },
    );
  });
});
