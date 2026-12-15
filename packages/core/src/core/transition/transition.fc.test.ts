import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { select, topics, type LevelId, type Topic } from "../../selectors";
import { createGridRuntime } from "../../shell";
import { makeEntityRowId, rootPath, type RowKey, type TreeNode } from "../shared";
import { createGridState, transition, type GridStructure } from "./index";

const structure: GridStructure = {
  rootLevel: "folders",
  levels: {
    folders: { columns: [{ id: "name" }], childLevels: ["files"] },
    files: { columns: [{ id: "name" }], childLevels: [] },
  },
};

const ROW_KEYS: readonly RowKey[] = ["a", "b", "c", "d"];
const root = rootPath("folders");

type FolderSpec = { readonly key: RowKey; readonly name: string; readonly files: readonly RowKey[] };

const folders = fc.uniqueArray(
  fc.record<FolderSpec>({
    key: fc.constantFrom(...ROW_KEYS),
    name: fc.constantFrom("old", "new"),
    files: fc.uniqueArray(fc.constantFrom(...ROW_KEYS)),
  }),
  { selector: (folder) => folder.key },
);

const defaults = fc.oneof(fc.constantFrom("all" as const, "none" as const), fc.subarray([...ROW_KEYS]));
const good = { rowKey: "a", levelName: "folders", columns: {} };
// One broken row, or a broken list, put among good rows or under one.
const brokenRow = fc.oneof(
  fc.constantFrom<unknown>(null, undefined, 7, "row", []),
  fc.constantFrom<unknown>("", null, undefined, 7, {}).map((rowKey) => ({ ...good, rowKey })),
  fc.constantFrom<unknown>("draft", "folder", null, 7).map((kind) => ({ ...good, kind })),
  fc.constantFrom<unknown>(undefined, null, "columns", []).map((columns) => ({ ...good, columns })),
  fc.constantFrom<unknown>(null, "files", []).map((children) => ({ ...good, children })),
);
const brokenList = fc.constantFrom<unknown>(null, undefined, 7, "rows", {}, [good, good]);
const badData = fc.oneof(
  brokenList,
  fc.tuple(folders, brokenRow, folders).map(([before, row, after]) => [...toNodes(before), row, ...toNodes(after)]),
  brokenRow.map((row) => [{ ...good, children: { files: [row] } }]),
  fc.constantFrom<unknown>(null, 7, "rows", [good, good]).map((files) => [{ ...good, children: { files } }]),
);

const step = fc.oneof(
  fc.record({ row: fc.constantFrom(...ROW_KEYS), expanded: fc.boolean() }),
  fc.record({ data: folders }),
  fc.record({ badData }),
);

// Equal rows are the same object, as in a host that changes its rows immutably,
// so the sequences below cover rows the grid may reuse as well as new ones.
const nodes = new Map<string, TreeNode>();
function nodeOf(make: () => TreeNode, ...identity: readonly unknown[]): TreeNode {
  const key = JSON.stringify(identity);
  const node = nodes.get(key) ?? make();
  nodes.set(key, node);
  return node;
}

function toNodes(specs: readonly FolderSpec[]): TreeNode[] {
  return specs.map(({ key, name, files }) =>
    nodeOf(
      () => ({
        rowKey: key,
        levelName: "folders",
        columns: { name },
        children: {
          files: files.map((file) =>
            nodeOf(() => ({ rowKey: file, levelName: "files", columns: { name: file } }), file),
          ),
        },
      }),
      key,
      name,
      files,
    ),
  );
}

describe("grid transition properties", () => {
  it("draws the last good rows and remembers each row's expansion through any expansion and data changes, bad data included", () => {
    fc.assert(
      fc.property(folders, defaults, fc.array(step, { maxLength: 20 }), (initial, byDefault, steps) => {
        const runtime = createGridRuntime({ schema: structure, defaultExpanded: byDefault });
        const rootLevel = runtime.read(topics.grid()).rootLevel;

        // Stay subscribed throughout, as a mounted component does, so a change
        // the transition fails to report leaves a stale snapshot behind.
        const watched = new Map<string, Topic<unknown>>();
        const watch = (topic: Topic<unknown>) => {
          const key = JSON.stringify(topic);
          if (watched.has(key)) return;
          watched.set(key, topic);
          runtime.subscribe(topic, () => {});
        };
        const watchLevel = (level: LevelId) =>
          [topics.level(level), topics.sequence(level), topics.rows(level)].forEach(watch);
        [topics.grid(), topics.levels()].forEach(watch);
        watchLevel(rootLevel);
        for (const key of ROW_KEYS) {
          const row = makeEntityRowId(root, key);
          [topics.row(rootLevel, row), topics.rowData(rootLevel, row), topics.cell(rootLevel, row, "name")].forEach(
            watch,
          );
        }

        let shown: readonly FolderSpec[] = [];
        // A row does what the user last asked of it, and until then what the default says.
        const asked = new Map<RowKey, boolean>();
        const isExpanded = (key: RowKey) =>
          asked.get(key) ?? (typeof byDefault === "string" ? byDefault === "all" : byDefault.includes(key));

        const check = () => {
          const rows = runtime.getSnapshot(topics.sequence(rootLevel))!.rows;
          expect(rows.map((row) => row.id)).toEqual(shown.map((folder) => makeEntityRowId(root, folder.key)));

          for (const folder of shown) {
            const view = runtime.getSnapshot(topics.row(rootLevel, makeEntityRowId(root, folder.key)))!;
            expect(view.row.columns.name).toBe(folder.name);
            expect(view.detailsExpanded).toBe(isExpanded(folder.key));
            const fileNames = view.details.flatMap(({ id }) => {
              watchLevel(id);
              return runtime.getSnapshot(topics.rows(id))!.rows.map((row) => row.columns.name);
            });
            expect(fileNames).toEqual(isExpanded(folder.key) ? folder.files : []);
          }
          for (const topic of watched.values()) {
            expect(runtime.getSnapshot(topic)).toEqual(runtime.read(topic));
          }
        };

        check();
        for (const next of [{ data: initial }, ...steps]) {
          if ("data" in next) {
            shown = next.data;
            expect(runtime.dispatch({ do: "setData", data: toNodes(next.data) })).toEqual({ ok: true });
          } else if ("badData" in next) {
            const before = runtime.read(topics.rows(rootLevel));
            const reply = runtime.dispatch({ do: "setData", data: next.badData as readonly TreeNode[] });
            expect(reply).toMatchObject({ ok: false, refusal: { why: "badData" } });
            expect(runtime.read(topics.rows(rootLevel))).toBe(before);
          } else {
            const isShown = shown.some((folder) => folder.key === next.row);
            const reply = runtime.dispatch({
              do: "setDetailsExpanded",
              level: rootLevel,
              row: makeEntityRowId(root, next.row),
              expanded: next.expanded,
            });
            expect(reply.ok).toBe(isShown);
            if (isShown) asked.set(next.row, next.expanded);
          }
          check();
        }
      }),
    );
  });

  it("either shows every row it is given or refuses them all, whatever it is given", () => {
    const mostly = (usual: fc.Arbitrary<unknown>) =>
      fc.oneof({ weight: 9, arbitrary: usual }, { weight: 1, arbitrary: fc.anything() });
    const anyRow = fc.record(
      {
        rowKey: mostly(fc.constantFrom(...ROW_KEYS)),
        kind: mostly(fc.constantFrom("record", "computed-record", "summary")),
        columns: mostly(fc.object()),
        children: mostly(fc.record({ files: mostly(fc.constant([])) })),
      },
      { requiredKeys: ["rowKey", "columns"] },
    );
    const state = createGridState(structure, "all");

    fc.assert(
      fc.property(fc.oneof(fc.array(anyRow, { maxLength: 4 }), fc.anything()), (data) => {
        const made = transition(state, { command: { do: "setData", data: data as readonly TreeNode[] } });
        if (made.reply.ok) {
          const shown = select(made.state, topics.rows(made.state.rootLevel))!.rows.map((row) => row.columns);
          expect(shown).toEqual((data as readonly TreeNode[]).map((node) => node.columns));
        } else {
          expect(made.state).toBe(state);
          expect(made.topics.scopes).toEqual([]);
        }
      }),
      { numRuns: 1000 },
    );
  });
});
