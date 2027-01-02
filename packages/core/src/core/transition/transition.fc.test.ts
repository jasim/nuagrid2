import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY } from "../../../testing/source-abilities";
import { select, topics, type Topic } from "../../selectors";
import { createGridRuntime } from "../../shell";
import { createInMemoryDataSource, type DataSource, type InMemoryDataSource } from "../data-source";
import type { GridEffect } from "../effects";
import { ListedRows } from "../listed-rows";
import { LevelPath, RowId, type RowKey, type RowNode } from "../shared";
import { createGridState, transition, type GridState, type GridStructure } from "./index";

const structure: GridStructure = {
  rootLevelName: "folders",
  levels: {
    folders: { columns: [{ id: "name" }], childLevels: ["files"] },
    files: { columns: [{ id: "name" }], childLevels: [] },
  },
};

const ROW_KEYS: readonly RowKey[] = ["a", "b", "c", "d"];
const root = LevelPath.root("folders");

type Folder = {
  readonly key: RowKey;
  readonly name: string;
  /** The files of the folder, or something the grid cannot show in their place. */
  readonly files: readonly RowKey[] | { readonly broken: unknown };
};

const defaults = fc.boolean();
const good = { rowKey: "a", levelName: "folders", values: {} };
// One broken row, or a broken list, put among good folders or in one.
const brokenRow = fc.oneof(
  fc.constantFrom<unknown>(null, undefined, 7, "row", []),
  fc.constantFrom<unknown>("", null, undefined, 7, {}).map((rowKey) => ({ ...good, rowKey })),
  fc.constantFrom<unknown>("draft", "folder", null, 7).map((kind) => ({ ...good, kind })),
  fc.constantFrom<unknown>(undefined, null, "values", []).map((values) => ({ ...good, values })),
  fc.constantFrom<unknown>(null, 7, "rows", [good]).map((childLevels) => ({ ...good, childLevels })),
);
const brokenList = fc.constantFrom<unknown>(null, undefined, 7, "rows", {}, [good, good]);
const brokenFiles = fc.oneof(
  brokenRow.map((row) => [row]),
  fc.constantFrom<unknown>(null, 7, "rows", {}, [good, good]),
);

const folders = fc.uniqueArray(
  fc.record<Folder>({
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

/** What the source holds: folders, or something the grid cannot show in their place. */
type Held = { readonly folders: readonly Folder[] } | { readonly badData: unknown };
const held: fc.Arbitrary<Held> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ folders }) },
  { weight: 1, arbitrary: fc.record({ badData }) },
);

type Step =
  | { readonly do: "expand"; readonly rowKey: RowKey; readonly isExpanded: boolean }
  | { readonly do: "replace"; readonly held: Held }
  /** The host updates some rows where they are. */
  | {
      readonly do: "update";
      readonly rowKey: RowKey;
      readonly update: "rename" | "refill" | "remove" | "insert" | { readonly file: RowKey };
    }
  | { readonly do: "refetchWhenShown" }
  /** Answers one of the fetches that are out, or fails it. Nothing is out for long in a source that answers at once. */
  | { readonly do: "answer"; readonly which: number; readonly isFailure: boolean };
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("expand" as const),
      rowKey: fc.constantFrom(...ROW_KEYS),
      isExpanded: fc.boolean(),
    }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("replace" as const), held }) },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("update" as const),
      rowKey: fc.constantFrom(...ROW_KEYS),
      update: fc.oneof(
        fc.constantFrom("rename" as const, "refill" as const, "remove" as const, "insert" as const),
        fc.record({ file: fc.constantFrom(...ROW_KEYS) }),
      ),
    }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("refetchWhenShown" as const) }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant("answer" as const), which: fc.nat(), isFailure: fc.boolean() }) },
);

// Equal rows are the same object, as in a host that changes its rows immutably,
// so the sequences below cover rows the grid may reuse as well as new ones.
const nodes = new Map<string, RowNode>();
function nodeOf(createNode: () => RowNode, ...identity: readonly unknown[]): RowNode {
  const key = JSON.stringify(identity);
  const node = nodes.get(key) ?? createNode();
  nodes.set(key, node);
  return node;
}

function isGood(files: Folder["files"]): files is readonly RowKey[] {
  return !("broken" in files);
}

function fileNode(file: RowKey): RowNode {
  return nodeOf(() => ({ rowKey: file, levelName: "files", values: { name: file } }), file);
}

function toNodes(folders: readonly Folder[]): RowNode[] {
  return folders.map(({ key, name, files }) =>
    nodeOf(
      () => ({
        rowKey: key,
        levelName: "folders",
        values: { name },
        childLevels: {
          files: isGood(files) ? files.map(fileNode) : (files.broken as readonly RowNode[]),
        },
      }),
      key,
      name,
      files,
    ),
  );
}

function nodesOf(data: Held): readonly RowNode[] {
  return "folders" in data ? toNodes(data.folders) : (data.badData as readonly RowNode[]);
}

/** Updates the rows in the source and says what it holds then. An update that does not fit what it holds is left out. */
function updateHeld(source: InMemoryDataSource, data: Held, { rowKey, update }: Extract<Step, { do: "update" }>): Held {
  if (!("folders" in data)) return data;
  const { folders } = data;
  const folder = folders.find(({ key }) => key === rowKey);
  if (update === "insert") {
    if (folder) return data;
    const added: Folder = { key: rowKey, name: "new", files: ["a"] };
    source.updateRows(root, [{ kind: "insert", node: toNodes([added])[0], beforeRowKey: folders[0]?.key }]);
    return { folders: [added, ...folders] };
  }
  if (!folder) return data;
  const changedTo = (next: Folder): Held => ({ folders: folders.map((each) => (each === folder ? next : each)) });
  if (update === "remove") {
    source.updateRows(root, [{ kind: "remove", rowKey: rowKey }]);
    return { folders: folders.filter((each) => each !== folder) };
  }
  if (update === "rename") {
    const next = { ...folder, name: folder.name === "old" ? "new" : "old" };
    source.updateRows(root, [{ kind: "replace", node: toNodes([next])[0] }]);
    return changedTo(next);
  }
  const { files } = folder;
  if (update === "refill") {
    const next = { ...folder, files: ROW_KEYS.filter((file) => !isGood(files) || !files.includes(file)) };
    source.updateRows(root, [{ kind: "replace", node: toNodes([next])[0] }]);
    return changedTo(next);
  }
  if (!isGood(files)) return data;
  const hasFile = files.includes(update.file);
  source.updateRows(LevelPath.child(root, rowKey, "files"), [
    hasFile ? { kind: "remove", rowKey: update.file } : { kind: "insert", node: fileNode(update.file) },
  ]);
  return changedTo({
    ...folder,
    files: hasFile ? files.filter((file) => file !== update.file) : [...files, update.file],
  });
}

type PendingFetch = {
  readonly path: LevelPath;
  readonly signal: AbortSignal;
  readonly end: (isFailure: boolean) => void;
};

/**
 * The same source, with each answer held back until the test lets it go. The
 * rows in an answer are those there were when the grid asked, so one that is
 * late is also out of date.
 */
function answeringLater(source: InMemoryDataSource) {
  const pending: PendingFetch[] = [];
  const dataSource: DataSource = {
    ...source,
    fetch(request, signal) {
      const answer = source.fetch(request, signal);
      return new Promise((resolve, reject) => {
        pending.push({
          path: request.path,
          signal,
          end: (isFailure) => (isFailure ? reject(new Error("offline")) : resolve(answer)),
        });
      });
    },
  };
  return { dataSource, pending };
}

const answersDelivered = () => new Promise((resolve) => setImmediate(resolve));

/** A grid, with a listener on all it could draw, as mounted components have. */
function watchedGrid(dataSource: DataSource, areDetailsExpandedByDefault: boolean) {
  const runtime = createGridRuntime({
    schema: structure,
    dataSource,
    areDetailsExpandedByDefault: areDetailsExpandedByDefault,
  });
  const watched = new Map<string, Topic<unknown>>();
  const watch = (topic: Topic<unknown>) => {
    const key = JSON.stringify(topic);
    if (watched.has(key)) return;
    watched.set(key, topic);
    runtime.subscribe(topic, () => {});
  };
  const watchLevel = (path: LevelPath) =>
    [topics.level(path), topics.rowSequence(path), topics.listedRows(path)].forEach(watch);
  [topics.grid(), topics.openLevels()].forEach(watch);
  watchLevel(root);
  for (const key of ROW_KEYS) {
    const rowId = RowId.createForEntity(root, key);
    [topics.row(rowId), topics.rowValues(rowId), topics.cell(rowId, "name")].forEach(watch);
  }

  // A row does what the user last asked of it, and until then what the default says.
  const asked = new Map<RowKey, boolean>();
  const isExpanded = (key: RowKey) => asked.get(key) ?? areDetailsExpandedByDefault;

  return {
    runtime,

    expand(key: RowKey, isExpanded: boolean): void {
      const rowId = RowId.createForEntity(root, key);
      const isListed = runtime.read(topics.row(rowId)) !== undefined;
      const reply = runtime.dispatch({ do: "setDetailsExpanded", rowId, isExpanded });
      expect(reply.ok).toBe(isListed);
      if (reply.ok) asked.set(key, isExpanded);
    },

    /** Holds after every step, whatever is still on its way. */
    checkAlways(): void {
      expect(runtime.read(topics.grid()).life).toBe("live");
      for (const key of ROW_KEYS) {
        const view = runtime.read(topics.row(RowId.createForEntity(root, key)));
        if (!view) continue;
        expect(view.isDetailsExpanded).toBe(isExpanded(key));
        expect(view.detailPaths).toHaveLength(isExpanded(key) ? 1 : 0);
        for (const detailPath of view.detailPaths) watchLevel(detailPath);
      }
      // A change that is not reported leaves the snapshot of what drew it out of date.
      for (const topic of watched.values()) expect(runtime.getSnapshot(topic)).toEqual(runtime.read(topic));
    },

    /** Holds once every fetch has been answered. */
    checkShows(data: Held): void {
      const status = (path: LevelPath) => runtime.read(topics.level(path))!.status;
      if ("badData" in data) {
        expect(status(root)).toMatch(/Error$/);
        return;
      }
      expect(status(root)).toBe("ready");
      const rows = ListedRows.referencesBetween(runtime.read(topics.rowSequence(root))!, 0, Infinity);
      expect(rows.map((row) => row!.id)).toEqual(data.folders.map((folder) => RowId.createForEntity(root, folder.key)));
      for (const { key, name, files } of data.folders) {
        const view = runtime.read(topics.row(RowId.createForEntity(root, key)))!;
        expect(view.source.values.name).toBe(name);
        for (const detailPath of view.detailPaths) {
          expect(status(detailPath)).toMatch(isGood(files) ? /^ready$/ : /Error$/);
          if (isGood(files)) {
            expect(
              ListedRows.between(runtime.read(topics.listedRows(detailPath))!, 0, Infinity).map(
                (row) => row!.values.name,
              ),
            ).toEqual(files);
          }
        }
      }
    },
  };
}

describe("grid transition properties", () => {
  beforeEach(() => void vi.stubGlobal("reportError", () => {}));
  afterEach(() => void vi.unstubAllGlobals());

  it("shows what a source that answers at once holds after every expansion and every change to its rows", () => {
    fc.assert(
      fc.property(held, defaults, fc.array(step, { maxLength: 20 }), (initial, areDetailsExpandedByDefault, steps) => {
        const source = createInMemoryDataSource(nodesOf(initial));
        const grid = watchedGrid(source, areDetailsExpandedByDefault);
        let data = initial;
        const check = () => {
          grid.checkAlways();
          grid.checkShows(data);
        };
        check();
        for (const next of steps) {
          if (next.do === "expand") grid.expand(next.rowKey, next.isExpanded);
          if (next.do === "update") data = updateHeld(source, data, next);
          if (next.do === "refetchWhenShown") grid.runtime.dispatch({ do: "refetchWhenShown", path: root });
          if (next.do === "replace") {
            const rowsBefore = grid.runtime.read(topics.listedRows(root));
            data = next.held;
            source.replaceRows(nodesOf(data));
            if ("badData" in data) expect(grid.runtime.read(topics.listedRows(root))).toBe(rowsBefore);
          }
          check();
        }
      }),
    );
  });

  it("comes to show what the source holds however late, out of order or failed the answers", async () => {
    await fc.assert(
      fc.asyncProperty(
        held,
        defaults,
        fc.array(step, { maxLength: 25 }),
        async (initial, areDetailsExpandedByDefault, steps) => {
          const source = createInMemoryDataSource(nodesOf(initial));
          const { dataSource, pending } = answeringLater(source);
          const grid = watchedGrid(dataSource, areDetailsExpandedByDefault);
          let data = initial;
          const check = () => {
            grid.checkAlways();
            // One fetch at most is wanted for each level, shown or hidden.
            const wanted = pending.filter(({ signal }) => !signal.aborted).map(({ path }) => path);
            expect(new Set(wanted).size).toBe(wanted.length);
          };
          let hasFailed = false;
          const answer = async (which: number, isFailure: boolean) => {
            hasFailed ||= isFailure;
            pending.splice(which, 1)[0].end(isFailure);
            await answersDelivered();
            check();
          };

          check();
          for (const next of steps) {
            if (next.do === "expand") grid.expand(next.rowKey, next.isExpanded);
            if (next.do === "update") data = updateHeld(source, data, next);
            if (next.do === "refetchWhenShown") grid.runtime.dispatch({ do: "refetchWhenShown", path: root });
            if (next.do === "replace") {
              data = next.held;
              source.replaceRows(nodesOf(data));
            }
            if (next.do === "answer" && pending.length > 0) await answer(next.which % pending.length, next.isFailure);
            check();
          }

          // Nobody has to ask again to see the last change, however many came while a fetch was out.
          if (!hasFailed) {
            while (pending.length > 0) await answer(0, false);
            grid.checkShows(data);
          }

          // The source comes back: every level is asked for again, and every answer arrives, the last one first.
          grid.runtime.dispatch({ do: "refetchWhenShown", path: root });
          while (pending.length > 0) await answer(pending.length - 1, false);
          for (const key of ROW_KEYS) {
            const detailPaths = grid.runtime.read(topics.row(RowId.createForEntity(root, key)))?.detailPaths ?? [];
            for (const detailPath of detailPaths) grid.runtime.dispatch({ do: "refetchWhenShown", path: detailPath });
          }
          while (pending.length > 0) await answer(pending.length - 1, false);
          grid.checkShows(data);
        },
      ),
    );
  });

  it("either shows every row it is given or refuses them all, whatever it is given", () => {
    const mostly = (usual: fc.Arbitrary<unknown>) =>
      fc.oneof({ weight: 9, arbitrary: usual }, { weight: 1, arbitrary: fc.anything() });
    const anyRow = fc.record(
      {
        rowKey: mostly(fc.constantFrom(...ROW_KEYS)),
        kind: mostly(fc.constantFrom("record", "computed-record", "summary", "static")),
        values: mostly(fc.object()),
        childLevels: mostly(fc.record({ files: mostly(fc.constant([])) })),
      },
      { requiredKeys: ["rowKey", "values"] },
    );
    const start = createGridState(structure, true, READ_ONLY);
    const ticketOf = (from: GridState, kind: GridEffect["kind"]) => {
      let found = "";
      from.effects.forEach((effect, ticket) => {
        if (effect.kind === kind) found = ticket;
      });
      return found;
    };
    const state = start;
    const ticket = ticketOf(state, "fetch");

    fc.assert(
      fc.property(fc.oneof(fc.array(anyRow, { maxLength: 4 }), fc.anything()), (nodes) => {
        const made = transition(state, { kind: "result", ticket, result: { kind: "rowsFetched", nodes } });
        const listed = ListedRows.between(select(made.state, topics.listedRows(root))!, 0, Infinity).map(
          (row) => row!.values,
        );
        if (select(made.state, topics.level(root))!.status === "ready") {
          expect(listed).toEqual((nodes as readonly RowNode[]).map((node) => node.values));
        } else {
          expect(listed).toEqual([]);
          expect(made.notices).toHaveLength(1);
        }
      }),
      { numRuns: 1000 },
    );
  });
});
