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

type FolderSpec = {
  readonly key: RowKey;
  readonly name: string;
  /** The files of the folder, or something the grid cannot show in their place. */
  readonly files: readonly RowKey[] | { readonly broken: unknown };
};

const defaults = fc.oneof(fc.constantFrom("all" as const, "none" as const), fc.subarray([...ROW_KEYS]));
const good = { rowKey: "a", levelName: "folders", columns: {} };
// One broken row, or a broken list, put among good folders or in one.
const brokenRow = fc.oneof(
  fc.constantFrom<unknown>(null, undefined, 7, "row", []),
  fc.constantFrom<unknown>("", null, undefined, 7, {}).map((rowKey) => ({ ...good, rowKey })),
  fc.constantFrom<unknown>("draft", "folder", null, 7).map((kind) => ({ ...good, kind })),
  fc.constantFrom<unknown>(undefined, null, "columns", []).map((columns) => ({ ...good, columns })),
  fc.constantFrom<unknown>(null, 7, "rows", [good]).map((children) => ({ ...good, children })),
);
const brokenList = fc.constantFrom<unknown>(null, undefined, 7, "rows", {}, [good, good]);
const brokenFiles = fc.oneof(
  brokenRow.map((row) => [row]),
  fc.constantFrom<unknown>(null, 7, "rows", {}, [good, good]),
);

const folders = fc.uniqueArray(
  fc.record<FolderSpec>({
    key: fc.constantFrom(...ROW_KEYS),
    name: fc.constantFrom("old", "new"),
    files: fc.oneof(
      { weight: 5, arbitrary: fc.uniqueArray(fc.constantFrom(...ROW_KEYS)) },
      { weight: 1, arbitrary: brokenFiles.map((broken) => ({ broken })) },
    ),
  }),
  { selector: (folder) => folder.key },
);
const badData = fc.oneof(
  brokenList,
  fc.tuple(folders, brokenRow, folders).map(([before, row, after]) => [...toNodes(before), row, ...toNodes(after)]),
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

function isGood(files: FolderSpec["files"]): files is readonly RowKey[] {
  return !("broken" in files);
}

function toNodes(specs: readonly FolderSpec[]): TreeNode[] {
  return specs.map(({ key, name, files }) =>
    nodeOf(
      () => ({
        rowKey: key,
        levelName: "folders",
        columns: { name },
        children: {
          files: isGood(files)
            ? files.map((file) => nodeOf(() => ({ rowKey: file, levelName: "files", columns: { name: file } }), file))
            : (files.broken as readonly TreeNode[]),
        },
      }),
      key,
      name,
      files,
    ),
  );
}

describe("grid transition properties", () => {
  it("draws the last good rows and remembers each row's expansion through any expansion and data changes, bad data at any depth included", () => {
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
            expect(view.canExpandDetails).toBe(true);
          }
          for (const topic of watched.values()) {
            expect(runtime.getSnapshot(topic)).toEqual(runtime.read(topic));
          }
        };

        check();
        for (const next of [{ data: initial }, ...steps]) {
          if ("data" in next) {
            // Broken files matter only while their folder is expanded.
            const drawable = next.data.every((folder) => isGood(folder.files) || !isExpanded(folder.key));
            if (drawable) shown = next.data;
            const reply = runtime.dispatch({ do: "setData", data: toNodes(next.data) });
            expect(reply).toMatchObject(drawable ? { ok: true } : { ok: false, refusal: { why: "badData" } });
          } else if ("badData" in next) {
            const before = runtime.read(topics.rows(rootLevel));
            const reply = runtime.dispatch({ do: "setData", data: next.badData as readonly TreeNode[] });
            expect(reply).toMatchObject({ ok: false, refusal: { why: "badData" } });
            expect(runtime.read(topics.rows(rootLevel))).toBe(before);
          } else {
            const folder = shown.find((each) => each.key === next.row);
            const applies = folder !== undefined && (isGood(folder.files) || !next.expanded);
            const reply = runtime.dispatch({
              do: "setDetailsExpanded",
              level: rootLevel,
              row: makeEntityRowId(root, next.row),
              expanded: next.expanded,
            });
            expect(reply.ok).toBe(applies);
            if (applies) asked.set(next.row, next.expanded);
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
