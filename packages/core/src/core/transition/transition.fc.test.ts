import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { topics, type LevelId, type Topic } from "../../selectors";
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

const step = fc.oneof(fc.record({ toggle: fc.constantFrom(...ROW_KEYS) }), fc.record({ data: folders }));

function toNodes(specs: readonly FolderSpec[]): TreeNode[] {
  return specs.map(({ key, name, files }) => ({
    rowKey: key,
    levelName: "folders",
    columns: { name },
    children: { files: files.map((file) => ({ rowKey: file, levelName: "files", columns: { name: file } })) },
  }));
}

describe("grid transition properties", () => {
  it("draws the current rows and remembers each row's expansion through any toggles and data changes", () => {
    fc.assert(
      fc.property(folders, fc.array(step, { maxLength: 20 }), (initial, steps) => {
        const runtime = createGridRuntime({
          initialState: createGridState(structure, toNodes(initial), "all"),
          transition,
        });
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
        watchLevel(rootLevel);
        for (const key of ROW_KEYS) watch(topics.row(rootLevel, makeEntityRowId(root, key)));

        let shown = initial;
        const expanded = new Set(initial.map((folder) => folder.key));

        const check = () => {
          const rows = runtime.getSnapshot(topics.sequence(rootLevel))!.rows;
          expect(rows.map((row) => row.id)).toEqual(shown.map((folder) => makeEntityRowId(root, folder.key)));

          for (const folder of shown) {
            const view = runtime.getSnapshot(topics.row(rootLevel, makeEntityRowId(root, folder.key)))!;
            expect(view.row.columns.name).toBe(folder.name);
            expect(view.detailsExpanded).toBe(expanded.has(folder.key));
            const fileNames = view.details.flatMap((level) => {
              watchLevel(level);
              return runtime.getSnapshot(topics.rows(level))!.rows.map((row) => row.columns.name);
            });
            expect(fileNames).toEqual(expanded.has(folder.key) ? folder.files : []);
          }
          for (const topic of watched.values()) {
            expect(runtime.getSnapshot(topic)).toEqual(runtime.read(topic));
          }
        };

        check();
        for (const next of steps) {
          if ("data" in next) {
            shown = next.data;
            runtime.dispatch({ do: "setData", structure, data: toNodes(next.data) });
          } else {
            const isShown = shown.some((folder) => folder.key === next.toggle);
            const reply = runtime.dispatch({
              do: "toggleDetails",
              level: rootLevel,
              row: makeEntityRowId(root, next.toggle),
            });
            expect(reply.ok).toBe(isShown);
            if (isShown && !expanded.delete(next.toggle)) expanded.add(next.toggle);
          }
          check();
        }
      }),
    );
  });
});
