import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Expansion, LevelPath, RowId } from "./index";

// The model is the history itself: a row is expanded as the last step that
// spoke of it says (one for the row, for every row of its list, or for every
// row of the grid), and as the rows of its level, or else of the grid, started
// when none did.

const customers = LevelPath.root("customers");
const PATHS: readonly LevelPath[] = [
  customers,
  LevelPath.child(customers, "A", "orders"),
  LevelPath.child(customers, "B", "orders"),
];
const ROWS: readonly RowId[] = PATHS.flatMap((path) => ["1", "2", "3"].map((key) => RowId.createForEntity(path, key)));

type Step =
  | { readonly do: "one"; readonly rowId: RowId; readonly isExpanded: boolean }
  | { readonly do: "all"; readonly path: LevelPath | null; readonly isExpanded: boolean };

const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constant("one" as const),
      rowId: fc.constantFrom(...ROWS),
      isExpanded: fc.boolean(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant("all" as const),
      path: fc.constantFrom(null, ...PATHS),
      isExpanded: fc.boolean(),
    }),
  },
);

type Start = { readonly isExpandedByDefault: boolean; readonly defaultsByLevelName: ReadonlyMap<string, boolean> };

const start: fc.Arbitrary<Start> = fc.record({
  isExpandedByDefault: fc.boolean(),
  defaultsByLevelName: fc
    .dictionary(fc.constantFrom("customers", "orders"), fc.boolean())
    .map((defaults) => new Map(Object.entries(defaults))),
});
const started = ({ isExpandedByDefault, defaultsByLevelName }: Start) =>
  Expansion.create(isExpandedByDefault, defaultsByLevelName);

function modelIsExpanded(start: Start, history: readonly Step[], rowId: RowId): boolean {
  for (let index = history.length - 1; index >= 0; index--) {
    const each = history[index];
    if (each.do === "one" ? each.rowId === rowId : each.path === null || each.path === RowId.levelPath(rowId))
      return each.isExpanded;
  }
  const levelName = LevelPath.levelName(RowId.levelPath(rowId));
  return start.defaultsByLevelName.get(levelName) ?? start.isExpandedByDefault;
}

function stepped(expansion: Expansion, each: Step): Expansion {
  return each.do === "one"
    ? Expansion.setRowExpanded(expansion, each.rowId, each.isExpanded)
    : Expansion.setAllRowsExpanded(expansion, each.path, each.isExpanded);
}

describe("Expansion", () => {
  it("says of every row what the last step that spoke of it said, or how its level, or else the grid, started when none did", () => {
    fc.assert(
      fc.property(start, fc.array(step, { maxLength: 40 }), (start, steps) => {
        let expansion = started(start);
        for (let count = 0; count <= steps.length; count++) {
          if (count > 0) expansion = stepped(expansion, steps[count - 1]);
          const history = steps.slice(0, count);
          for (const rowId of ROWS) {
            expect(Expansion.isExpanded(expansion, rowId)).toBe(modelIsExpanded(start, history, rowId));
          }
        }
      }),
    );
  });

  it("names among a list's candidates every row of it that is expanded, and no more than it has rows", () => {
    fc.assert(
      fc.property(
        start,
        fc.array(step, { maxLength: 40 }),
        fc.integer({ min: 0, max: 4 }),
        (start, steps, rowCount) => {
          const expansion = steps.reduce(stepped, started(start));
          for (const path of PATHS) {
            const candidates = Expansion.candidates(expansion, path, rowCount);
            if (candidates === "all") continue;
            expect(candidates.length).toBeLessThanOrEqual(rowCount);
            const expanded = ROWS.filter(
              (rowId) => RowId.levelPath(rowId) === path && modelIsExpanded(start, steps, rowId),
            );
            for (const rowId of expanded) expect(candidates).toContain(rowId);
            for (const rowId of candidates) expect(RowId.levelPath(rowId)).toBe(path);
          }
        },
      ),
    );
  });

  it("says a list is alike in two records only when every row of it is expanded the same in both", () => {
    fc.assert(
      fc.property(start, fc.array(step, { maxLength: 20 }), fc.array(step, { maxLength: 6 }), (start, steps, more) => {
        const before = steps.reduce(stepped, started(start));
        const after = more.reduce(stepped, before);
        for (const path of PATHS) {
          if (!Expansion.isAlikeForList(before, after, path)) continue;
          for (const rowId of ROWS.filter((each) => RowId.levelPath(each) === path)) {
            expect(Expansion.isExpanded(after, rowId)).toBe(Expansion.isExpanded(before, rowId));
          }
        }
      }),
    );
  });

  it("is the same record when every row of a list, or of the grid, is set again to what it was just set to", () => {
    fc.assert(
      fc.property(
        start,
        fc.array(step, { maxLength: 20 }),
        fc.constantFrom(null, ...PATHS),
        fc.boolean(),
        (start, steps, path, areExpanded) => {
          const set = Expansion.setAllRowsExpanded(steps.reduce(stepped, started(start)), path, areExpanded);
          expect(Expansion.setAllRowsExpanded(set, path, areExpanded)).toBe(set);
        },
      ),
    );
  });
});
