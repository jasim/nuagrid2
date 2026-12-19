import { describe, expect, it } from "vitest";
import { OpenLevels } from "../src/core/open-levels";
import { RowId } from "../src/core/shared";
import { transition, type GridCommand, type GridInput, type GridTransition } from "../src/core/transition";
import { Invalidation, topics, type Topic } from "../src/selectors";
import { customersPath, initialSource, structure } from "./customers-and-orders";
import { allTopics, brokenLaws } from "./laws";
import { advanceSession, createSession, foldSession } from "./session";

const rowA = RowId.createEntityRowId(customersPath, "A");
const loaded = foldSession(createSession(structure, "none", initialSource), [{ kind: "answer" }, { kind: "answer" }]);
const ROOT = OpenLevels.rootId(loaded.state.openLevels);
const command = (command: GridCommand): GridInput => ({ kind: "command", command });
const expandACommand: GridCommand = { do: "setDetailsExpanded", levelId: ROOT, rowId: rowA, expanded: true };
const expandA = command(expandACommand);

describe("allTopics", () => {
  it("lists the grid, the open levels and the cursor, then each open level with its rows and their cells", () => {
    const rowB = RowId.createEntityRowId(customersPath, "B");
    const names = allTopics(loaded.state).map((topic) => JSON.stringify(topic));
    for (const topic of [topics.grid(), topics.openLevels(), topics.cursor(), topics.level(ROOT), topics.rowSequence(ROOT), topics.listedRows(ROOT)]) {
      expect(names).toContain(JSON.stringify(topic));
    }
    for (const topic of [topics.row(ROOT, rowB), topics.rowValues(ROOT, rowB), topics.cell(ROOT, rowB, "name")]) {
      expect(names).toContain(JSON.stringify(topic));
    }
  });

  it("lists a topic of every kind", () => {
    // A kind added to `Topic` does not compile here until it is listed, and then fails until `allTopics` lists it.
    const everyKind: Record<Topic["kind"], true> = {
      grid: true,
      openLevels: true,
      cursor: true,
      level: true,
      rowSequence: true,
      listedRows: true,
      row: true,
      rowValues: true,
      cell: true,
    };
    expect(new Set(allTopics(loaded.state).map((topic) => topic.kind))).toEqual(new Set(Object.keys(everyKind)));
  });

  it("lists only what a grid has once it is disposed", () => {
    const disposed = advanceSession(loaded, { kind: "command", command: { do: "dispose" } });
    expect(allTopics(disposed.state)).toEqual([topics.grid(), topics.openLevels(), topics.cursor()]);
  });
});

describe("brokenLaws", () => {
  const made = transition(loaded.state, expandA);

  it("is empty for what transition makes: a command, a result nobody waits for, a refused command", () => {
    const unwaitedFor: GridInput = { kind: "result", ticket: "fetch:99", result: { kind: "rowsFetched", nodes: [] } };
    const refused = command({ do: "refetch", levelId: 99 });
    for (const input of [expandA, unwaitedFor, refused]) {
      expect(brokenLaws(loaded.state, input, transition(loaded.state, input))).toEqual([]);
    }
  });

  it("says law 5 when a result that nobody waits for changed the state, made a notice or invalidated a topic", () => {
    const unwaitedFor: GridInput = { kind: "result", ticket: "fetch:99", result: { kind: "rowsFetched", nodes: [] } };
    expect(brokenLaws(loaded.state, unwaitedFor, made).join("\n")).toMatch(/Law 5: .*did not return the state it was given/);
    const stateKept: GridTransition = { ...made, state: loaded.state };
    expect(brokenLaws(loaded.state, unwaitedFor, stateKept).join("\n")).toMatch(/Law 5: .*invalidated \d+ topics/);
    expect(brokenLaws(loaded.state, unwaitedFor, { ...stateKept, notices: [{ kind: "hostError" } as never] }).join("\n")).toMatch(/Law 5: .*made 1 notices/);
  });

  it("says law 6 for each topic that shows something else and that the invalidation leaves out", () => {
    const broken = brokenLaws(loaded.state, expandA, { ...made, invalidation: Invalidation.none });
    expect(broken).toContain(`Law 6: ${JSON.stringify(topics.row(ROOT, rowA))} shows something else, and the invalidation does not cover it.`);
    expect(broken).toContain(`Law 6: ${JSON.stringify(topics.openLevels())} shows something else, and the invalidation does not cover it.`);
  });

  it("says law 6 of a closed level that the invalidation leaves out", () => {
    const opened = foldSession(loaded, [{ kind: "command", command: expandACommand }]);
    const collapse = command({ do: "setDetailsExpanded", levelId: ROOT, rowId: rowA, expanded: false });
    const collapsed = transition(opened.state, collapse);
    const levelId = OpenLevels.detailsOf(opened.state.openLevels, ROOT, rowA)![0].id;
    expect(brokenLaws(opened.state, collapse, { ...collapsed, invalidation: Invalidation.none })).toContain(
      `Law 6: ${JSON.stringify(topics.level(levelId))} shows something else, and the invalidation does not cover it.`,
    );
  });

  it("says law 7 for each rule that the state made breaks", () => {
    const withoutEffects = { ...made.state, effects: loaded.state.effects };
    expect(brokenLaws(loaded.state, expandA, { ...made, state: withoutEffects }).join("\n")).toMatch(/Law 7: Effect .* is called for but not listed/);
  });

  it("says that a refused command did not return the state it was given", () => {
    const refused = command({ do: "refetch", levelId: 99 });
    const changed: GridTransition = { ...transition(loaded.state, refused), state: made.state };
    expect(brokenLaws(loaded.state, refused, changed).join("\n")).toMatch(/refused as noSuchLevel did not return the state it was given/);
  });
});
