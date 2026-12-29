import { describe, expect, it } from "vitest";
import { LevelPath, type ColId, type CommitResult, type PendingWrites, RowId, type RowKey } from "../shared";
import { DataSync, type SyncTransition } from "./index";

const orders = LevelPath.root("orders");
const lines = LevelPath.child(orders, "1", "lines");
const error = new Error("503");

/** The level just opened and its first fetch sent, as for a shown level. */
const fetching = (path = orders) => DataSync.fetchStale(DataSync.open(DataSync.create(), path).sync, path).sync;
const loaded = () => DataSync.rowsFetched(fetching(), orders).sync;
/** `sync` with one more level open, whose rows have come. */
const openAndLoad = (sync: DataSync, path: LevelPath) =>
  DataSync.rowsFetched(DataSync.fetchStale(DataSync.open(sync, path).sync, path).sync, path).sync;
const load = (sync: DataSync, path = orders) => DataSync.loadAt(sync, path);
/** The stamp of the fetch out for a level, if there is one. */
const stampOut = (sync: DataSync, path = orders) => DataSync.fetchOut(sync, path)?.stamp;

const edit = (rowKey: RowKey, colId: ColId, value: unknown) => ({
  rowKey,
  colId,
  value,
  rowValues: { [colId]: "before" },
});
/** The user types one value in a cell. */
const type = (sync: DataSync, rowKey: RowKey, colId: ColId, value: unknown, path = orders) =>
  DataSync.writeCells(sync, path, [edit(rowKey, colId, value)]);
/** Orders and the lines under one of them, both loaded, with a cell of the lines being saved. */
const writtenBelow = () => type(openAndLoad(loaded(), lines), "x", "sku", "S1", lines).sync;
const SAVED: CommitResult = { kind: "saved" };
const REFUSED: CommitResult = { kind: "refused", reason: "too low" };
const UNCLEAR: CommitResult = { kind: "unclear", reason: "timeout" };
/** The cells in the commit that is out, as `rowKey.colId=value`. */
const cellsOut = (sync: DataSync) =>
  (DataSync.commitOut(sync)?.operations ?? []).map((operation) =>
    operation.kind === "set" ? `${operation.rowKey}.${operation.colId}=${String(operation.value)}` : operation.kind,
  );
/** Each pending cell of a level, as `rowKey.colId`, with what is shown in it. */
const pendingCellsOf = ({ cells }: PendingWrites) =>
  Object.fromEntries(
    [...cells].flatMap(([rowKey, byColId]) =>
      [...byColId].map(([colId, { value, state }]) => [`${rowKey}.${colId}`, [value, state.status]]),
    ),
  );
const eventsOf = ({ changes }: SyncTransition) =>
  changes.flatMap((change) => (change.kind === "event" ? [change.event] : []));
const promisesEnded = ({ changes }: SyncTransition) => changes.filter(({ kind }) => kind === "promiseEnded");

describe("one fetch is out for a level at a time", () => {
  it("sends one, however often a stale level is asked for", () => {
    const opened = DataSync.open(DataSync.create(), orders);
    expect(opened.stalePaths).toEqual([orders]);
    expect(stampOut(opened.sync)).toBeUndefined();

    const sent = DataSync.fetchStale(opened.sync, orders);
    expect(sent).toMatchObject({ stalePaths: [], changes: [{ kind: "load", path: orders }] });
    expect(DataSync.fetchOut(sent.sync, orders)).toBeDefined();
    expect(DataSync.fetchStale(sent.sync, orders).sync).toBe(sent.sync);
  });

  it("replaces the fetch that is out with refetchImmediate, and ends every promise with the answer to the last", () => {
    const first = DataSync.refetchImmediate(fetching(), orders, 7);
    const second = DataSync.refetchImmediate(first.sync, orders, 8);
    const stamps = [fetching(), first.sync, second.sync].map((sync) => stampOut(sync));
    expect(stamps).not.toContain(undefined);
    expect(new Set(stamps).size).toBe(3);
    expect(promisesEnded(second)).toEqual([]);

    const outcomes: [SyncTransition, string][] = [
      [DataSync.rowsFetched(second.sync, orders), "ready"],
      [DataSync.rowsFetchFailed(second.sync, orders, error), "error"],
      [DataSync.close(second.sync, orders), "disposed"],
      [DataSync.dispose(second.sync), "disposed"],
    ];
    for (const [ended, outcome] of outcomes) {
      expect(promisesEnded(ended)).toEqual([7, 8].map((promiseId) => ({ kind: "promiseEnded", promiseId, outcome })));
      expect(stampOut(ended.sync)).toBeUndefined();
    }
    // Each ends once.
    const again = DataSync.refetchImmediate(outcomes[0][0].sync, orders, 9);
    expect(promisesEnded(DataSync.rowsFetched(again.sync, orders))).toEqual([
      { kind: "promiseEnded", promiseId: 9, outcome: "ready" },
    ]);
  });

  it("keeps the fetches of two levels apart, and forgets a level that closes", () => {
    const both = DataSync.fetchStale(DataSync.open(fetching(), lines).sync, lines).sync;
    expect(stampOut(both, lines)).not.toEqual(stampOut(both));
    const closed = DataSync.close(both, lines).sync;
    expect(load(closed, lines)).toBeUndefined();
    expect(stampOut(closed)).toEqual(stampOut(both));
    expect(DataSync.markStale(closed, lines)).toMatchObject({ stalePaths: [], changes: [] });
    expect(DataSync.markStale(closed, lines).sync).toBe(closed);
  });
});

describe("a level has one stale mark", () => {
  it("is set by markStale and cleared by sending a fetch", () => {
    const marked = DataSync.markStale(loaded(), orders);
    expect(marked.stalePaths).toEqual([orders]);
    expect(stampOut(marked.sync)).toBeUndefined();
    for (const sent of [DataSync.fetchStale(marked.sync, orders), DataSync.refetchImmediate(marked.sync, orders, 7)]) {
      const answered = DataSync.rowsFetched(sent.sync, orders);
      expect(answered.stalePaths).toEqual([]);
      expect(load(answered.sync)).toEqual({ status: "idle" });
      expect(DataSync.fetchStale(answered.sync, orders).sync).toBe(answered.sync);
    }
  });

  it("is kept by an answer, so changes while a fetch is out leave it out and lead to one more", () => {
    const out = fetching();
    const changed = DataSync.markStale(DataSync.markStale(out, orders).sync, orders);
    expect(changed.stalePaths).toEqual([]);
    expect(stampOut(changed.sync)).toEqual(stampOut(out));

    for (const answered of [
      DataSync.rowsFetched(changed.sync, orders),
      DataSync.rowsFetchFailed(changed.sync, orders, error),
    ]) {
      expect(answered.stalePaths).toEqual([orders]);
      const more = DataSync.fetchStale(answered.sync, orders).sync;
      expect(stampOut(more)).toBeDefined();
      expect(DataSync.rowsFetched(more, orders).stalePaths).toEqual([]);
    }
  });

  it("waits in a level that nobody asks to fetch, as a hidden one, however often it is set", () => {
    const marked = DataSync.markStale(DataSync.markStale(loaded(), orders).sync, orders);
    expect(stampOut(marked.sync)).toBeUndefined();
    expect(marked.stalePaths).toEqual([orders]);
    expect(stampOut(DataSync.fetchStale(marked.sync, orders).sync)).toBeDefined();
  });
});

describe("a failed fetch", () => {
  it("shows its error and is not sent again until the level is marked stale or refetchImmediate asks", () => {
    const failed = DataSync.rowsFetchFailed(fetching(), orders, error);
    expect(failed).toMatchObject({ stalePaths: [], changes: [{ kind: "load", path: orders, error }] });
    expect(load(failed.sync)).toEqual({ status: "error", error });
    expect(DataSync.fetchStale(failed.sync, orders).sync).toBe(failed.sync);

    const marked = DataSync.markStale(failed.sync, orders);
    expect(marked.stalePaths).toEqual([orders]);
    expect(load(marked.sync)).toEqual({ status: "error", error });
    for (const sent of [DataSync.fetchStale(marked.sync, orders), DataSync.refetchImmediate(failed.sync, orders, 7)]) {
      expect(stampOut(sent.sync)).toBeDefined();
      expect(load(DataSync.rowsFetched(sent.sync, orders).sync)).toEqual({ status: "idle" });
    }
  });
});

describe("writes are shown over the rows, and saved one commit at a time in the user's order", () => {
  it("shows a write from when it is made until its answer comes, and then hands it to the rows", () => {
    const written = type(loaded(), "a", "total", 20);
    expect(written.pendingChanged).toEqual([{ path: orders, rowKey: "a", colId: "total" }]);
    expect(pendingCellsOf(DataSync.pendingAt(written.sync, orders))).toEqual({ "a.total": [20, "saving"] });
    expect(DataSync.pendingAt(written.sync, lines).cells.size).toBe(0);
    expect(DataSync.commitOut(written.sync)).toMatchObject({
      path: orders,
      operations: [{ kind: "set", rowKey: "a", colId: "total", value: 20, valuesBefore: { total: "before" } }],
    });
    expect(DataSync.hasUnfinishedWrites(written.sync)).toBe(true);

    const answered = DataSync.commitAnswered(written.sync, [SAVED]);
    expect(answered.saved).toEqual([{ kind: "values", path: orders, rowKey: "a", values: { total: 20 } }]);
    expect(answered.pendingChanged).toEqual(written.pendingChanged);
    expect(pendingCellsOf(DataSync.pendingAt(answered.sync, orders))).toEqual({});
    expect(DataSync.commitOut(answered.sync)).toBeNull();
    expect(DataSync.hasUnfinishedWrites(answered.sync)).toBe(false);
  });

  it("sends the next only when the one that is out is answered, with every write to the level's cells that waits", () => {
    let { sync } = type(loaded(), "a", "total", 1);
    sync = type(sync, "b", "total", 2).sync;
    sync = type(sync, "c", "total", 3).sync;
    sync = type(sync, "b", "name", "B").sync;
    const first = DataSync.commitOut(sync);
    expect(cellsOut(sync)).toEqual(["a.total=1"]);

    sync = DataSync.commitAnswered(sync, [SAVED]).sync;
    expect(cellsOut(sync)).toEqual(["b.total=2", "c.total=3", "b.name=B"]);
    // Each has its own stamp, so a late answer to one is never taken for another's.
    expect(DataSync.commitOut(sync)?.stamp).not.toBe(first?.stamp);
    expect(DataSync.commitOut(DataSync.commitAnswered(sync, [SAVED, SAVED, SAVED]).sync)).toBeNull();
  });

  it("puts a new write in place of one that waits, and after one that is sent", () => {
    let { sync } = type(loaded(), "a", "total", 1);
    sync = type(sync, "b", "total", 2).sync;
    for (const value of [10, 11]) sync = type(sync, "a", "total", value).sync;
    expect(cellsOut(sync)).toEqual(["a.total=1"]);
    expect(pendingCellsOf(DataSync.pendingAt(sync, orders))).toEqual({
      "b.total": [2, "saving"],
      "a.total": [11, "saving"],
    });

    sync = DataSync.commitAnswered(sync, [SAVED]).sync;
    expect(pendingCellsOf(DataSync.pendingAt(sync, orders))).toMatchObject({ "a.total": [11, "saving"] });
    expect(cellsOut(sync)).toEqual(["b.total=2", "a.total=11"]);
    expect(DataSync.commitOut(DataSync.commitAnswered(sync, [SAVED, SAVED]).sync)).toBeNull();
  });

  it("takes many cells at once, as a paste does, and saves them all together, whatever was being saved in them", () => {
    let { sync } = type(loaded(), "a", "total", 1);
    sync = type(sync, "b", "total", 2).sync;
    const pasted = DataSync.writeCells(sync, orders, [
      edit("a", "total", 10),
      edit("a", "name", "A"),
      edit("b", "total", 20),
      edit("b", "name", "B"),
    ]);
    expect(pendingCellsOf(DataSync.pendingAt(pasted.sync, orders))).toEqual({
      "a.total": [10, "saving"],
      "a.name": ["A", "saving"],
      "b.total": [20, "saving"],
      "b.name": ["B", "saving"],
    });
    expect(cellsOut(pasted.sync)).toEqual(["a.total=1"]);

    sync = DataSync.commitAnswered(pasted.sync, [SAVED]).sync;
    expect(cellsOut(sync)).toEqual(["a.total=10", "a.name=A", "b.total=20", "b.name=B"]);
    expect(DataSync.commitAnswered(sync, [SAVED, SAVED, SAVED, SAVED]).sync.writes).toEqual([]);
  });

  it("sends the cells of three rows at once when nothing is out", () => {
    const edits = ["a", "b", "c"].map((rowKey) => edit(rowKey, "total", 5));
    expect(cellsOut(DataSync.writeCells(loaded(), orders, edits).sync)).toEqual([
      "a.total=5",
      "b.total=5",
      "c.total=5",
    ]);
  });

  it("sends changed cells and removes in separate commits, the kind that has waited longest first", () => {
    let { sync } = type(loaded(), "z", "total", 1);
    sync = type(sync, "a", "total", 2).sync;
    sync = DataSync.removeRows(sync, orders, [{ rowKey: "a", rowValues: {} }]).sync;
    sync = type(sync, "b", "total", 3).sync;

    sync = DataSync.commitAnswered(sync, [SAVED]).sync;
    expect(cellsOut(sync)).toEqual(["a.total=2", "b.total=3"]);
    sync = DataSync.commitAnswered(sync, [SAVED, SAVED]).sync;
    expect(DataSync.commitOut(sync)?.operations).toEqual([{ kind: "remove", rowKey: "a" }]);
    expect(DataSync.commitOut(DataSync.commitAnswered(sync, [SAVED]).sync)).toBeNull();
  });

  it("saves rows of two levels in separate commits, even when their keys are the same", () => {
    let { sync } = type(openAndLoad(loaded(), lines), "z", "total", 1);
    sync = type(sync, "x", "total", 2).sync;
    sync = type(sync, "x", "sku", "S1", lines).sync;

    sync = DataSync.commitAnswered(sync, [SAVED]).sync;
    expect(DataSync.commitOut(sync)?.path).toBe(orders);
    expect(cellsOut(sync)).toEqual(["x.total=2"]);
    sync = DataSync.commitAnswered(sync, [SAVED]).sync;
    expect(DataSync.commitOut(sync)?.path).toBe(lines);
    expect(cellsOut(sync)).toEqual(["x.sku=S1"]);
  });

  it("keeps the writes of a level that closes, saves them in their turn, and shows them again if it opens again", () => {
    const both = DataSync.open(loaded(), lines).sync;
    const written = type(type(both, "x", "sku", "S1", lines).sync, "y", "sku", "S2", lines).sync;
    const closed = DataSync.close(written, lines).sync;
    expect(cellsOut(closed)).toEqual(["x.sku=S1"]);

    const answered = DataSync.commitAnswered(closed, [SAVED]);
    expect(answered).toMatchObject({ saved: [], pendingChanged: [] });
    expect(cellsOut(answered.sync)).toEqual(["y.sku=S2"]);
    expect(pendingCellsOf(DataSync.pendingAt(DataSync.open(answered.sync, lines).sync, lines))).toEqual({
      "y.sku": ["S2", "saving"],
    });
  });

  it("sends nothing after dispose", () => {
    const { sync } = DataSync.dispose(type(type(loaded(), "a", "total", 1).sync, "b", "total", 2).sync);
    expect(DataSync.commitOut(sync)).toBeNull();
    expect(DataSync.commitAnswered(sync, [SAVED]).sync).toBe(sync);
  });
});

describe("a confirmed save goes into the rows and onto a fetch that is out", () => {
  const userEditsSavedDuringFetch = (sync: DataSync, path = orders) =>
    DataSync.fetchOut(sync, path)?.userEditsSavedDuringFetch;

  it("is on the fetch that was out, but not on one sent later", () => {
    const answered = DataSync.commitAnswered(type(fetching(), "a", "total", 20).sync, [SAVED]);
    expect(answered.saved).toHaveLength(1);
    expect(userEditsSavedDuringFetch(answered.sync)).toEqual(answered.saved);
    // The save neither replaces that fetch nor asks for another.
    expect(stampOut(answered.sync)).toEqual(stampOut(fetching()));
    expect(DataSync.rowsFetched(answered.sync, orders).stalePaths).toEqual([]);

    const replaced = DataSync.refetchImmediate(answered.sync, orders, 7).sync;
    expect(userEditsSavedDuringFetch(replaced)).toEqual([]);
  });

  it("leaves its level and those above it with nothing to fetch", () => {
    const { sync, stalePaths } = DataSync.commitAnswered(writtenBelow(), [SAVED]);
    expect(stalePaths).toEqual([]);
    for (const path of [lines, orders]) expect(DataSync.fetchStale(sync, path).sync).toBe(sync);
  });

  it("has what the data source says the row and the master row now hold", () => {
    const both = DataSync.fetchStale(DataSync.open(fetching(), lines).sync, lines).sync;
    const value = { values: { price: 5, tax: 1 }, masterValues: { total: 9 } };
    const answered = DataSync.commitAnswered(type(both, "x", "sku", "S1", lines).sync, [{ kind: "saved", value }]);
    // The column written keeps what was sent when the answer leaves it out.
    const own = { kind: "values", path: lines, rowKey: "x", values: { sku: "S1", price: 5, tax: 1 } };
    const master = { kind: "values", path: orders, rowKey: "1", values: { total: 9 } };
    expect(answered.saved).toEqual([own, master]);
    expect(userEditsSavedDuringFetch(answered.sync, lines)).toEqual([own]);
    expect(userEditsSavedDuringFetch(answered.sync)).toEqual([master]);
  });

  it("reaches the open levels above when its own has closed", () => {
    const both = DataSync.open(loaded(), lines).sync;
    const closed = DataSync.close(type(both, "x", "sku", "S1", lines).sync, lines).sync;
    const { saved } = DataSync.commitAnswered(closed, [{ kind: "saved", value: { masterValues: { total: 9 } } }]);
    expect(saved).toEqual([{ kind: "values", path: orders, rowKey: "1", values: { total: 9 } }]);
  });
});

describe("a new row is read-only while it is being saved", () => {
  const savedRow = (rowKey: RowKey, values = {}) => ({ rowKey, levelName: "orders", values });
  const addDraft = (sync: DataSync, rowKey = "d1") => DataSync.addDraft(sync, orders, { rowKey, values: {} }).sync;
  const drafts = (sync: DataSync) => DataSync.pendingAt(sync, orders).drafts;
  /** A draft with a cell typed in it, submitted, with promise 5. */
  const submitted = (sync = loaded()) =>
    DataSync.submitDraft(type(addDraft(sync), "d1", "name", "Ann").sync, orders, "d1", 5);

  it("takes edits until it is submitted, and none from then until its answer", () => {
    const edited = type(type(addDraft(loaded()), "d1", "name", "An").sync, "d1", "name", "Ann");
    expect(edited.pendingChanged).toEqual([{ path: orders, rowKey: "d1", colId: null }]);
    expect(DataSync.commitOut(edited.sync)).toBeNull();
    expect(drafts(edited.sync)).toEqual([
      { rowKey: "d1", writeId: expect.any(Number), values: { name: "Ann" }, state: { status: "editing" } },
    ]);

    // Sent at once, or waiting behind another commit.
    const waiting = submitted(type(loaded(), "a", "total", 1).sync).sync;
    expect(cellsOut(waiting)).toEqual(["a.total=1"]);
    for (const sync of [submitted().sync, waiting]) {
      expect(drafts(sync)).toMatchObject([{ rowKey: "d1", values: { name: "Ann" }, state: { status: "saving" } }]);
      expect(type(sync, "d1", "name", "Bo").sync).toBe(sync);
      expect(DataSync.removeRows(sync, orders, [{ rowKey: "d1", rowValues: {} }]).sync).toBe(sync);
    }
    // An edit of other rows with it, such as a paste, leaves it out.
    const pasted = DataSync.writeCells(submitted().sync, orders, [edit("d1", "name", "Bo"), edit("a", "name", "Bo")]);
    expect(pasted.pendingChanged).toEqual([{ path: orders, rowKey: "a", colId: "name" }]);
    expect(drafts(pasted.sync)).toMatchObject([{ values: { name: "Ann" } }]);
  });

  it("becomes a row of the level under the key the data source gives, which is not told the grid's", () => {
    const { sync } = submitted(fetching());
    expect(DataSync.commitOut(sync)?.operations).toEqual([{ kind: "insert", values: { name: "Ann" } }]);
    const node = savedRow("7", { name: "Ann", total: 0 });
    const answered = DataSync.commitAnswered(sync, [{ kind: "saved", value: { node } }]);
    expect(answered).toMatchObject({
      renamed: [
        {
          path: orders,
          rowIdBefore: RowId.createForEntity(orders, "d1"),
          rowIdAfter: RowId.createForEntity(orders, "7"),
        },
      ],
      saved: [{ kind: "insert", path: orders, node }],
      pendingChanged: [{ path: orders, rowKey: "d1", colId: null }],
    });
    expect(eventsOf(answered)).toMatchObject([
      {
        kind: "writeSaved",
        path: orders,
        operation: { kind: "insert", rowKey: "d1", values: { name: "Ann" } },
        saved: { kind: "insert", node },
      },
    ]);
    expect(promisesEnded(answered)).toEqual([{ kind: "promiseEnded", promiseId: 5, outcome: "saved" }]);
    expect(drafts(answered.sync)).toEqual([]);
    expect(DataSync.fetchOut(answered.sync, orders)?.userEditsSavedDuringFetch).toEqual(answered.saved);
  });

  it("is sent with every value it was given, also of no column, and with its variant", () => {
    const row = { rowKey: "d1", values: { parentKey: "p" }, variant: "child" };
    const added = DataSync.addDraft(loaded(), orders, row).sync;
    expect(drafts(added)).toMatchObject([row]);
    const { sync } = DataSync.submitDraft(type(added, "d1", "name", "Ann").sync, orders, "d1");
    expect(DataSync.commitOut(sync)?.operations).toEqual([
      { kind: "insert", values: { parentKey: "p", name: "Ann" }, variant: "child" },
    ]);
  });

  it("is saved when the cursor leaves it if it was touched, and stays unsent if not", () => {
    const touched = type(addDraft(loaded()), "d1", "name", "Ann").sync;
    expect(DataSync.hasUnfinishedWrites(touched)).toBe(true);
    expect(cellsOut(DataSync.leaveDraft(touched, orders, "d1").sync)).toEqual(["insert"]);

    // The values it was added with do not count: the user typed none of them.
    const untouched = DataSync.addDraft(loaded(), orders, { rowKey: "d1", values: { parentKey: "p" } }).sync;
    expect(DataSync.hasUnfinishedWrites(untouched)).toBe(false);
    expect(DataSync.leaveDraft(untouched, orders, "d1").sync).toBe(untouched);
  });

  it("is saved when its level closes if it was touched, and dropped if not", () => {
    let sync = addDraft(addDraft(addDraft(loaded()), "d2"), "d3");
    sync = DataSync.close(type(sync, "d2", "name", "Bo").sync, orders).sync;
    expect(drafts(sync)).toMatchObject([{ rowKey: "d2", state: { status: "saving" } }]);
    expect(cellsOut(sync)).toEqual(["insert"]);
  });

  it("is left alone when another level closes with a new row of its own", () => {
    const touched = type(addDraft(openAndLoad(loaded(), lines)), "d1", "name", "Ann").sync;
    const both = DataSync.addDraft(touched, lines, { rowKey: "d2", values: {} }).sync;
    const closed = DataSync.close(both, lines).sync;
    expect(drafts(closed)).toMatchObject([{ rowKey: "d1", values: { name: "Ann" }, state: { status: "editing" } }]);
    expect(DataSync.commitOut(closed)).toBeNull();
  });

  it("is saved with nothing to put in the rows when its level closed before the answer", () => {
    const closed = DataSync.close(submitted().sync, orders).sync;
    const answered = DataSync.commitAnswered(closed, [{ kind: "saved", value: { node: savedRow("7") } }]);
    expect(answered).toMatchObject({ renamed: [], saved: [], pendingChanged: [] });
    expect(promisesEnded(answered)).toEqual([{ kind: "promiseEnded", promiseId: 5, outcome: "saved" }]);
    expect(answered.sync.writes).toEqual([]);
  });

  it("is dropped by a remove when it was not sent, which ends the remove's promise", () => {
    const removed = DataSync.removeRows(type(addDraft(loaded()), "d1", "name", "Ann").sync, orders, [
      { rowKey: "d1", rowValues: {}, promiseId: 6 },
    ]);
    expect(drafts(removed.sync)).toEqual([]);
    expect(DataSync.commitOut(removed.sync)).toBeNull();
    expect(removed.changes).toEqual([{ kind: "promiseEnded", promiseId: 6, outcome: "cancelled" }]);
  });

  it("ends its promise as disposed when the grid is disposed before the answer", () => {
    expect(promisesEnded(DataSync.dispose(submitted().sync))).toEqual([
      { kind: "promiseEnded", promiseId: 5, outcome: "disposed" },
    ]);
  });
});

describe("a remove", () => {
  const rows = [
    { rowKey: "a", rowValues: { total: 1 }, promiseId: 5 },
    { rowKey: "b", rowValues: { total: 2 }, promiseId: 6 },
  ];

  it("marks its rows until they are saved, together and after the writes made before it, and then takes them from the rows", () => {
    const written = type(type(loaded(), "z", "total", 1).sync, "a", "total", 9).sync;
    const removed = DataSync.removeRows(written, orders, rows);
    expect(removed.pendingChanged).toEqual(["a", "b"].map((rowKey) => ({ path: orders, rowKey, colId: null })));
    expect([...DataSync.pendingAt(removed.sync, orders).removes]).toMatchObject([
      ["a", { state: { status: "saving" } }],
      ["b", { state: { status: "saving" } }],
    ]);

    let { sync } = DataSync.commitAnswered(removed.sync, [SAVED]);
    expect(cellsOut(sync)).toEqual(["a.total=9"]);
    ({ sync } = DataSync.commitAnswered(sync, [SAVED]));
    expect(DataSync.commitOut(sync)?.operations).toEqual(rows.map(({ rowKey }) => ({ kind: "remove", rowKey })));
    const answered = DataSync.commitAnswered(sync, [SAVED, SAVED]);
    expect(answered.saved).toEqual(rows.map(({ rowKey }) => ({ kind: "remove", path: orders, rowKey })));
    expect(promisesEnded(answered)).toEqual(
      rows.map(({ promiseId }) => ({ kind: "promiseEnded", promiseId, outcome: "saved" })),
    );
    expect(DataSync.pendingAt(answered.sync, orders).removes.size).toBe(0);
  });

  it("is sent once when its row is removed again before that, and each promise still ends", () => {
    const busy = type(loaded(), "z", "total", 1).sync;
    const removal = { rowKey: "a", rowValues: { total: 1 } };
    const first = DataSync.removeRows(busy, orders, [{ ...removal, promiseId: 5 }]);
    const second = DataSync.removeRows(first.sync, orders, [{ ...removal, promiseId: 6 }]);
    expect(promisesEnded(second)).toEqual([{ kind: "promiseEnded", promiseId: 5, outcome: "cancelled" }]);

    const { sync } = DataSync.commitAnswered(second.sync, [SAVED]);
    expect(DataSync.commitOut(sync)?.operations).toEqual([{ kind: "remove", rowKey: "a" }]);
    const answered = DataSync.commitAnswered(sync, [SAVED]);
    expect(promisesEnded(answered)).toEqual([{ kind: "promiseEnded", promiseId: 6, outcome: "saved" }]);
    expect(answered.sync.writes).toEqual([]);
  });
});

describe("a failed save stays, marked, until the user acts", () => {
  const written = () => DataSync.writeCells(loaded(), orders, [edit("a", "total", -5)]).sync;

  it("keeps the value, says why, tells the host once, and lets other writes go on", () => {
    const failures: [CommitResult, string][] = [
      [REFUSED, "refused"],
      [UNCLEAR, "unclear"],
    ];
    for (const [result, status] of failures) {
      const answered = DataSync.commitAnswered(type(written(), "b", "total", 2).sync, [result]);
      expect(eventsOf(answered)).toMatchObject([
        {
          kind: "writeFailed",
          path: orders,
          writeId: DataSync.failedWrites(answered.sync)[0].id,
          operation: { rowKey: "a", value: -5 },
          failure: { status },
        },
      ]);
      expect(answered.saved).toEqual([]);
      expect(answered.pendingChanged).toEqual([{ path: orders, rowKey: "a", colId: "total" }]);
      expect(pendingCellsOf(DataSync.pendingAt(answered.sync, orders))).toEqual({
        "a.total": [-5, status],
        "b.total": [2, "saving"],
      });
      expect(cellsOut(answered.sync)).toEqual(["b.total=2"]);

      // Neither other saves nor what is fetched decides anything about it.
      let sync = DataSync.commitAnswered(answered.sync, [SAVED]).sync;
      sync = DataSync.rowsFetched(DataSync.refetchImmediate(sync, orders, 7).sync, orders).sync;
      expect(DataSync.failedWrites(sync)).toMatchObject([
        { path: orders, operation: { rowKey: "a" }, state: { status } },
      ]);
      expect(DataSync.commitOut(sync)).toBeNull();
      expect(DataSync.hasUnfinishedWrites(sync)).toBe(true);
    }
  });

  it("marks the level and those above it stale when it is unclear, and marks nothing when it is refused", () => {
    expect(DataSync.commitAnswered(writtenBelow(), [REFUSED]).stalePaths).toEqual([]);
    expect(DataSync.commitAnswered(writtenBelow(), [UNCLEAR]).stalePaths).toEqual([lines, orders]);
    // It goes on past the level's parent.
    const shipments = LevelPath.child(lines, "x", "shipments");
    const allLoaded = openAndLoad(openAndLoad(loaded(), lines), shipments);
    const shipmentWritten = type(allLoaded, "s", "status", "sent", shipments).sync;
    expect(DataSync.commitAnswered(shipmentWritten, [UNCLEAR]).stalePaths).toEqual([shipments, lines, orders]);
    // A closed level's reaches the open ones above.
    expect(DataSync.commitAnswered(DataSync.close(writtenBelow(), lines).sync, [UNCLEAR]).stalePaths).toEqual([orders]);

    // A fetch that is out may have been read before the save, so one more follows it.
    const out = DataSync.refetchImmediate(written(), orders, 7).sync;
    const answered = DataSync.commitAnswered(out, [UNCLEAR]);
    expect(answered.stalePaths).toEqual([]);
    expect(DataSync.rowsFetched(answered.sync, orders).stalePaths).toEqual([orders]);
  });

  /** The totals of three rows, in one commit that is out. */
  const threeOut = () =>
    DataSync.writeCells(
      loaded(),
      orders,
      ["a", "b", "c"].map((rowKey) => edit(rowKey, "total", 5)),
    ).sync;

  it("is only the cell that failed when a commit of several rows is saved in part", () => {
    const answered = DataSync.commitAnswered(threeOut(), [SAVED, REFUSED, SAVED]);
    expect(answered.saved).toEqual(
      ["a", "c"].map((rowKey) => ({ kind: "values", path: orders, rowKey, values: { total: 5 } })),
    );
    expect(pendingCellsOf(DataSync.pendingAt(answered.sync, orders))).toEqual({ "b.total": [5, "refused"] });
  });

  it("is every cell of the commit when the connection fails, and a retry of one sends that one", () => {
    const { sync, stalePaths } = DataSync.commitAnswered(threeOut(), [UNCLEAR, UNCLEAR, UNCLEAR]);
    expect(pendingCellsOf(DataSync.pendingAt(sync, orders))).toEqual({
      "a.total": [5, "unclear"],
      "b.total": [5, "unclear"],
      "c.total": [5, "unclear"],
    });
    expect(stalePaths).toEqual([orders]);
    const failedB = DataSync.failedWrites(sync).find(({ operation }) => operation.rowKey === "b")!;
    expect(cellsOut(DataSync.retryWrite(sync, orders, failedB.id).sync)).toEqual(["b.total=5"]);
  });

  it("is never made up: an answer without exactly one result for each write is a mistake in the grid", () => {
    for (const results of [[], [SAVED, SAVED]])
      expect(() => DataSync.commitAnswered(written(), results)).toThrow(/commit of 1 writes/);
  });

  it("is saved again by a retry, dropped by a cancel, and replaced by a new write to its cell", () => {
    const failed = DataSync.commitAnswered(written(), [REFUSED]).sync;
    const [{ id }] = DataSync.failedWrites(failed);

    const retried = DataSync.retryWrite(failed, orders, id);
    expect(cellsOut(retried.sync)).toEqual(["a.total=-5"]);
    expect(pendingCellsOf(DataSync.pendingAt(retried.sync, orders))).toEqual({ "a.total": [-5, "saving"] });
    expect(DataSync.failedWrites(retried.sync)).toEqual([]);

    const cancelled = DataSync.cancelWrite(failed, orders, id);
    expect(cancelled.pendingChanged).toEqual([{ path: orders, rowKey: "a", colId: "total" }]);
    expect(cancelled.sync.writes).toEqual([]);
    // One that is sent can no longer be taken back.
    expect(DataSync.cancelWrite(retried.sync, orders, id).sync).toBe(retried.sync);

    const typed = type(failed, "a", "total", 5).sync;
    expect(pendingCellsOf(DataSync.pendingAt(typed, orders))).toEqual({ "a.total": [5, "saving"] });
    expect(DataSync.failedWrites(typed)).toEqual([]);
  });

  it("keeps its place in the user's order, so a retry goes before the writes made after it", () => {
    let { sync } = type(written(), "b", "total", 2);
    sync = type(sync, "c", "total", 3).sync;
    sync = DataSync.commitAnswered(sync, [REFUSED]).sync;
    expect(cellsOut(sync)).toEqual(["b.total=2", "c.total=3"]);
    sync = type(sync, "d", "total", 4).sync;
    sync = DataSync.retryWrite(sync, orders, DataSync.failedWrites(sync)[0].id).sync;
    sync = DataSync.commitAnswered(sync, [SAVED, SAVED]).sync;
    expect(cellsOut(sync)).toEqual(["a.total=-5", "d.total=4"]);
  });

  it("stays when a row with the same key in another level is written or removed", () => {
    const failed = DataSync.commitAnswered(writtenBelow(), [REFUSED]).sync;
    const written = type(failed, "x", "sku", "S9").sync;
    const removed = DataSync.removeRows(failed, orders, [{ rowKey: "x", rowValues: {} }]).sync;
    for (const sync of [written, removed])
      expect(pendingCellsOf(DataSync.pendingAt(sync, lines))).toEqual({ "x.sku": ["S1", "refused"] });
  });

  it("is retried or cancelled by its path and id after its level closed", () => {
    const failed = DataSync.commitAnswered(DataSync.close(writtenBelow(), lines).sync, [REFUSED]).sync;
    const [{ id, operation }] = DataSync.failedWrites(failed);
    expect(operation).toMatchObject({ rowKey: "x", valuesBefore: { sku: "before" } });
    expect(cellsOut(DataSync.retryWrite(failed, lines, id).sync)).toEqual(["x.sku=S1"]);
    expect(DataSync.cancelWrite(failed, lines, id).sync.writes).toEqual([]);
  });

  it("lets a new row that failed be changed, and saves it as it then is", () => {
    const added = DataSync.addDraft(loaded(), orders, { rowKey: "d1", values: { name: "Ann" } }).sync;
    const { sync } = DataSync.submitDraft(added, orders, "d1", 5);
    const failed = DataSync.commitAnswered(sync, [REFUSED]);
    expect(promisesEnded(failed)).toEqual([{ kind: "promiseEnded", promiseId: 5, outcome: "refused" }]);

    const edited = type(failed.sync, "d1", "name", "Bo").sync;
    const [{ id }] = DataSync.failedWrites(edited);
    expect(DataSync.pendingAt(edited, orders).drafts).toEqual([
      { rowKey: "d1", writeId: id, values: { name: "Bo" }, state: { status: "refused", reason: "too low" } },
    ]);
    // Leaving the row does not send it again: the user asks for that.
    expect(DataSync.leaveDraft(edited, orders, "d1").sync).toBe(edited);
    const retried = DataSync.retryWrite(edited, orders, id).sync;
    expect(DataSync.commitOut(retried)?.operations).toEqual([{ kind: "insert", values: { name: "Bo" } }]);
    // The promise ended when the first save failed, and does not end again.
    const node = { rowKey: "7", levelName: "orders", values: { name: "Bo" } };
    expect(promisesEnded(DataSync.commitAnswered(retried, [{ kind: "saved", value: { node } }]))).toEqual([]);
  });

  it("lists a remove that failed with the row as last shown, and marks the row with why, by the write to retry", () => {
    const { sync } = DataSync.removeRows(loaded(), orders, [{ rowKey: "a", rowValues: { total: 1 }, promiseId: 5 }]);
    const failed = DataSync.commitAnswered(sync, [UNCLEAR]);
    expect(promisesEnded(failed)).toEqual([{ kind: "promiseEnded", promiseId: 5, outcome: "unclear" }]);
    expect(DataSync.failedWrites(failed.sync)).toMatchObject([
      { operation: { kind: "remove", rowKey: "a" }, removedRowValues: { total: 1 } },
    ]);
    expect(DataSync.pendingAt(failed.sync, orders).removes.get("a")).toEqual({
      writeId: DataSync.failedWrites(failed.sync)[0].id,
      state: { status: "unclear", reason: "timeout" },
    });
  });
});

describe("a failed save is dropped when there is a newer write", () => {
  it("drops a refused value that the user corrected while it was being saved, without a word", () => {
    const corrected = type(type(loaded(), "a", "total", -5).sync, "a", "total", 7).sync;
    const answered = DataSync.commitAnswered(corrected, [REFUSED]);
    expect(eventsOf(answered)).toEqual([]);
    expect(answered.stalePaths).toEqual([]);
    expect(pendingCellsOf(DataSync.pendingAt(answered.sync, orders))).toEqual({ "a.total": [7, "saving"] });
    expect(cellsOut(answered.sync)).toEqual(["a.total=7"]);
    expect(DataSync.commitAnswered(answered.sync, [SAVED]).sync.writes).toEqual([]);
  });

  it("still marks the level stale when the dropped one was unclear", () => {
    const answered = DataSync.commitAnswered(type(type(loaded(), "a", "total", -5).sync, "a", "total", 7).sync, [
      UNCLEAR,
    ]);
    expect(eventsOf(answered)).toEqual([]);
    expect(answered.stalePaths).toEqual([orders]);
    expect(DataSync.failedWrites(answered.sync)).toEqual([]);
  });

  it("counts a remove of the row as newer, whether the write failed before it or after", () => {
    const removal = [{ rowKey: "a", rowValues: { total: -5 } }];
    const { sync } = type(loaded(), "a", "total", -5);
    const failedBefore = DataSync.removeRows(DataSync.commitAnswered(sync, [REFUSED]).sync, orders, removal).sync;
    const failedAfter = DataSync.commitAnswered(DataSync.removeRows(sync, orders, removal).sync, [REFUSED]).sync;
    for (const removed of [failedBefore, failedAfter]) {
      expect(DataSync.failedWrites(removed)).toEqual([]);
      expect(DataSync.commitOut(removed)?.operations).toEqual([{ kind: "remove", rowKey: "a" }]);
    }
  });

  it("keeps one whose newer writes are to other cells or rows", () => {
    const { sync } = type(openAndLoad(loaded(), lines), "a", "total", -5);
    const removal = [{ rowKey: "a", rowValues: {} }];
    const others = [
      type(sync, "a", "name", "Ann"),
      DataSync.removeRows(sync, orders, [{ rowKey: "b", rowValues: {} }]),
      // A row of another level, with the same key.
      type(sync, "a", "total", 7, lines),
      DataSync.removeRows(sync, lines, removal),
    ];
    for (const other of others)
      expect(DataSync.failedWrites(DataSync.commitAnswered(other.sync, [REFUSED]).sync)).toMatchObject([
        { path: orders, operation: { rowKey: "a", colId: "total", value: -5 } },
      ]);
  });
});
