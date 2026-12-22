import { describe, expect, it } from "vitest";
import { LevelPath, type ColId, type CommitResult, type PendingWrites, RowId, type RowKey } from "../shared";
import { DataSync, type SyncTransition } from "./index";

const orders = LevelPath.root("orders");
const lines = LevelPath.child(orders, "1", "lines");
const error = new Error("503");

/** The level just opened and its first fetch sent, as for a shown level. */
const fetching = (path = orders) => DataSync.fetchStale(DataSync.open(DataSync.create(), path).sync, path).sync;
const loaded = () => DataSync.rowsFetched(fetching(), orders).sync;
const load = (sync: DataSync, path = orders) => DataSync.loadAt(sync, DataSync.topListOf(path));
/** The stamps of the fetches out for a level. */
const stampsOut = (sync: DataSync, path = orders) => DataSync.requestsOut(sync, path).fetches.map(({ stamp }) => stamp);

const edit = (rowKey: RowKey, colId: ColId, value: unknown) => ({ rowKey, colId, value, row: { [colId]: "before" } });
/** The user types one value in a cell. */
const type = (sync: DataSync, rowKey: RowKey, colId: ColId, value: unknown, path = orders) => DataSync.write(sync, path, [edit(rowKey, colId, value)]);
const SAVED: CommitResult = { status: "fulfilled" };
const commitOut = (sync: DataSync) => DataSync.gridRequestsOut(sync).commit;
/** The cells in the commit that is out, as `rowKey.colId=value`. */
const cellsOut = (sync: DataSync) =>
  (commitOut(sync)?.writes ?? []).map((op) => (op.kind === "set" ? `${op.rowKey}.${op.colId}=${String(op.value)}` : op.kind));
/** Each pending cell of a level, as `rowKey.colId`, with what is shown in it. */
const cellsShown = ({ cells }: PendingWrites) =>
  Object.fromEntries([...cells].flatMap(([rowKey, byColId]) => [...byColId].map(([colId, { value, state }]) => [`${rowKey}.${colId}`, [value, state.status]])));
const promisesEnded = ({ report }: SyncTransition) => report.filter(({ kind }) => kind === "promiseEnded");

describe("one fetch is out for a list at a time", () => {
  it("sends one, for the whole list, however often a stale list is asked for", () => {
    const opened = DataSync.open(DataSync.create(), orders);
    expect(opened.stale).toEqual([orders]);
    expect(stampsOut(opened.sync)).toEqual([]);

    const sent = DataSync.fetchStale(opened.sync, orders);
    expect(sent).toMatchObject({ stale: [], report: [{ kind: "load", path: orders }] });
    expect(DataSync.requestsOut(sent.sync, orders).fetches).toMatchObject([{ question: { whole: true } }]);
    expect(DataSync.fetchStale(sent.sync, orders).sync).toBe(sent.sync);
  });

  it("replaces the fetch that is out with refetchImmediate, and ends every promise with the answer to the last", () => {
    const first = DataSync.refetchImmediate(fetching(), orders, 7);
    const second = DataSync.refetchImmediate(first.sync, orders, 8);
    const stamps = [fetching(), first.sync, second.sync].map((sync) => stampsOut(sync));
    expect(stamps.map((each) => each.length)).toEqual([1, 1, 1]);
    expect(new Set(stamps.flat()).size).toBe(3);
    expect(promisesEnded(second)).toEqual([]);

    const outcomes: [SyncTransition, string][] = [
      [DataSync.rowsFetched(second.sync, orders), "ready"],
      [DataSync.rowsFetchFailed(second.sync, orders, error), "error"],
      [DataSync.close(second.sync, orders), "disposed"],
      [DataSync.dispose(second.sync), "disposed"],
    ];
    for (const [ended, outcome] of outcomes) {
      expect(promisesEnded(ended)).toEqual([7, 8].map((promiseId) => ({ kind: "promiseEnded", promiseId, outcome })));
      expect(stampsOut(ended.sync)).toEqual([]);
    }
    // Each ends once.
    const again = DataSync.refetchImmediate(outcomes[0][0].sync, orders, 9);
    expect(promisesEnded(DataSync.rowsFetched(again.sync, orders))).toEqual([{ kind: "promiseEnded", promiseId: 9, outcome: "ready" }]);
  });

  it("keeps the fetches of two levels apart, and forgets a level that closes", () => {
    const both = DataSync.fetchStale(DataSync.open(fetching(), lines).sync, lines).sync;
    expect(stampsOut(both, lines)).not.toEqual(stampsOut(both));
    const closed = DataSync.close(both, lines).sync;
    expect(load(closed, lines)).toBeUndefined();
    expect(stampsOut(closed)).toEqual(stampsOut(both));
    expect(DataSync.markStale(closed, lines)).toMatchObject({ stale: [], report: [] });
    expect(DataSync.markStale(closed, lines).sync).toBe(closed);
  });
});

describe("a list has one stale mark", () => {
  it("is set by markStale and cleared by sending a fetch", () => {
    const marked = DataSync.markStale(loaded(), orders);
    expect(marked.stale).toEqual([orders]);
    expect(stampsOut(marked.sync)).toEqual([]);
    for (const sent of [DataSync.fetchStale(marked.sync, orders), DataSync.refetchImmediate(marked.sync, orders, 7)]) {
      const answered = DataSync.rowsFetched(sent.sync, orders);
      expect(answered.stale).toEqual([]);
      expect(load(answered.sync)).toBe("idle");
      expect(DataSync.fetchStale(answered.sync, orders).sync).toBe(answered.sync);
    }
  });

  it("is kept by an answer, so changes while a fetch is out leave it out and lead to one more", () => {
    const out = fetching();
    const changed = DataSync.markStale(DataSync.markStale(out, orders).sync, orders);
    expect(changed.stale).toEqual([]);
    expect(stampsOut(changed.sync)).toEqual(stampsOut(out));

    for (const answered of [DataSync.rowsFetched(changed.sync, orders), DataSync.rowsFetchFailed(changed.sync, orders, error)]) {
      expect(answered.stale).toEqual([orders]);
      const more = DataSync.fetchStale(answered.sync, orders).sync;
      expect(stampsOut(more)).toHaveLength(1);
      expect(DataSync.rowsFetched(more, orders).stale).toEqual([]);
    }
  });

  it("waits in a level that nobody asks to fetch, as a hidden one, however often it is set", () => {
    const marked = DataSync.markStale(DataSync.markStale(loaded(), orders).sync, orders);
    expect(stampsOut(marked.sync)).toEqual([]);
    expect(marked.stale).toEqual([orders]);
    expect(stampsOut(DataSync.fetchStale(marked.sync, orders).sync)).toHaveLength(1);
  });
});

describe("a failed fetch", () => {
  it("shows its error and is not sent again until the list is marked stale or refetchImmediate asks", () => {
    const failed = DataSync.rowsFetchFailed(fetching(), orders, error);
    expect(failed).toMatchObject({ stale: [], report: [{ kind: "load", path: orders, error }] });
    expect(load(failed.sync)).toEqual({ error });
    expect(DataSync.fetchStale(failed.sync, orders).sync).toBe(failed.sync);

    const marked = DataSync.markStale(failed.sync, orders);
    expect(marked.stale).toEqual([orders]);
    expect(load(marked.sync)).toEqual({ error });
    for (const sent of [DataSync.fetchStale(marked.sync, orders), DataSync.refetchImmediate(failed.sync, orders, 7)]) {
      expect(stampsOut(sent.sync)).toHaveLength(1);
      expect(load(DataSync.rowsFetched(sent.sync, orders).sync)).toBe("idle");
    }
  });
});

describe("writes are shown over the rows, and saved one commit at a time in the user's order", () => {
  it("shows a write from when it is made until its answer comes, and then hands it to the rows", () => {
    const written = type(loaded(), "a", "total", 20);
    expect(written.pendingChanged).toEqual([{ path: orders, rowKey: "a", colId: "total" }]);
    expect(cellsShown(DataSync.pendingAt(written.sync, orders))).toEqual({ "a.total": [20, "saving"] });
    expect(DataSync.pendingAt(written.sync, lines).cells.size).toBe(0);
    expect(commitOut(written.sync)).toMatchObject({ path: orders, writes: [{ kind: "set", rowKey: "a", colId: "total", value: 20, row: { total: "before" } }] });
    expect(DataSync.hasUnfinishedWrites(written.sync)).toBe(true);

    const answered = DataSync.commitAnswered(written.sync, [SAVED]);
    expect(answered.saved).toEqual([{ kind: "values", path: orders, rowKey: "a", values: { total: 20 } }]);
    expect(answered.pendingChanged).toEqual(written.pendingChanged);
    expect(cellsShown(DataSync.pendingAt(answered.sync, orders))).toEqual({});
    expect(commitOut(answered.sync)).toBeNull();
    expect(DataSync.hasUnfinishedWrites(answered.sync)).toBe(false);
  });

  it("sends the next only when the one that is out is answered, with the waiting writes to other cells of its row", () => {
    let { sync } = type(loaded(), "a", "total", 1);
    sync = type(sync, "b", "total", 2).sync;
    sync = type(sync, "c", "total", 3).sync;
    sync = type(sync, "b", "name", "B").sync;
    const first = commitOut(sync);
    expect(cellsOut(sync)).toEqual(["a.total=1"]);

    sync = DataSync.commitAnswered(sync, [SAVED]).sync;
    expect(cellsOut(sync)).toEqual(["b.total=2", "b.name=B"]);
    expect(commitOut(sync)?.stamp).not.toBe(first?.stamp);
    sync = DataSync.commitAnswered(sync, [SAVED, SAVED]).sync;
    expect(cellsOut(sync)).toEqual(["c.total=3"]);
  });

  it("puts a new write in place of one that waits, and after one that is sent", () => {
    let { sync } = type(loaded(), "a", "total", 1);
    sync = type(sync, "b", "total", 2).sync;
    for (const value of [10, 11]) sync = type(sync, "a", "total", value).sync;
    expect(cellsOut(sync)).toEqual(["a.total=1"]);
    expect(cellsShown(DataSync.pendingAt(sync, orders))).toEqual({ "b.total": [2, "saving"], "a.total": [11, "saving"] });

    sync = DataSync.commitAnswered(sync, [SAVED]).sync;
    expect(cellsShown(DataSync.pendingAt(sync, orders))).toMatchObject({ "a.total": [11, "saving"] });
    expect(cellsOut(sync)).toEqual(["b.total=2"]);
    sync = DataSync.commitAnswered(sync, [SAVED]).sync;
    expect(cellsOut(sync)).toEqual(["a.total=11"]);
    expect(commitOut(DataSync.commitAnswered(sync, [SAVED]).sync)).toBeNull();
  });

  it("keeps the writes of a level that closes, saves them in their turn, and shows them again if it opens again", () => {
    const both = DataSync.open(loaded(), lines).sync;
    const written = type(type(both, "x", "sku", "S1", lines).sync, "y", "sku", "S2", lines).sync;
    const closed = DataSync.close(written, lines).sync;
    expect(cellsOut(closed)).toEqual(["x.sku=S1"]);

    const answered = DataSync.commitAnswered(closed, [SAVED]);
    expect(answered).toMatchObject({ saved: [], pendingChanged: [] });
    expect(cellsOut(answered.sync)).toEqual(["y.sku=S2"]);
    expect(cellsShown(DataSync.pendingAt(DataSync.open(answered.sync, lines).sync, lines))).toEqual({ "y.sku": ["S2", "saving"] });
  });

  it("sends nothing after dispose", () => {
    const { sync } = DataSync.dispose(type(type(loaded(), "a", "total", 1).sync, "b", "total", 2).sync);
    expect(commitOut(sync)).toBeNull();
    expect(DataSync.commitAnswered(sync, [SAVED]).sync).toBe(sync);
  });
});

describe("a confirmed save goes into the rows and onto a fetch that is out", () => {
  const savedMeanwhile = (sync: DataSync, path = orders) => DataSync.fetchOut(sync, DataSync.topListOf(path))?.savedMeanwhile;

  it("is on the fetch that was out, but not on one sent later", () => {
    const answered = DataSync.commitAnswered(type(fetching(), "a", "total", 20).sync, [SAVED]);
    expect(answered.saved).toHaveLength(1);
    expect(savedMeanwhile(answered.sync)).toEqual(answered.saved);
    // The save neither replaces that fetch nor asks for another.
    expect(stampsOut(answered.sync)).toEqual(stampsOut(fetching()));
    expect(DataSync.rowsFetched(answered.sync, orders).stale).toEqual([]);

    const replaced = DataSync.refetchImmediate(answered.sync, orders, 7).sync;
    expect(savedMeanwhile(replaced)).toEqual([]);
  });

  it("has what the data source says the row, the master row and the chrome rows now hold", () => {
    const both = DataSync.fetchStale(DataSync.open(fetching(), lines).sync, lines).sync;
    const chromeRows = [{ rowKey: "sum", values: { price: 9 } }];
    const value = { values: { price: 5, tax: 1 }, parentValues: { total: 9 }, chromeRows };
    const answered = DataSync.commitAnswered(type(both, "x", "sku", "S1", lines).sync, [{ status: "fulfilled", value }]);
    // The column written keeps what was sent when the answer leaves it out.
    const own = { kind: "values", path: lines, rowKey: "x", values: { sku: "S1", price: 5, tax: 1 } };
    const master = { kind: "values", path: orders, rowKey: "1", values: { total: 9 } };
    const chrome = { kind: "chromeRows", path: lines, chromeRows };
    expect(answered.saved).toEqual([own, master, chrome]);
    expect(savedMeanwhile(answered.sync, lines)).toEqual([own, chrome]);
    expect(savedMeanwhile(answered.sync)).toEqual([master]);
  });

  it("reaches the open levels above when its own has closed", () => {
    const both = DataSync.open(loaded(), lines).sync;
    const closed = DataSync.close(type(both, "x", "sku", "S1", lines).sync, lines).sync;
    const { saved } = DataSync.commitAnswered(closed, [{ status: "fulfilled", value: { parentValues: { total: 9 } } }]);
    expect(saved).toEqual([{ kind: "values", path: orders, rowKey: "1", values: { total: 9 } }]);
  });
});

describe("a new row is read-only while it is being saved", () => {
  const newRow = (rowKey: RowKey, values = {}) => ({ rowKey, levelName: "orders", values });
  const addDraft = (sync: DataSync, origin: "user" | "host" = "user", rowKey = "d1") => DataSync.addDraft(sync, orders, newRow(rowKey), origin).sync;
  const drafts = (sync: DataSync) => DataSync.pendingAt(sync, orders).drafts;
  /** A draft with a cell typed in it, submitted, with promise 5. */
  const submitted = (sync = loaded()) => DataSync.submitDraft(type(addDraft(sync), "d1", "name", "Ann").sync, orders, "d1", 5);

  it("takes edits until it is submitted, and none from then until its answer", () => {
    const edited = type(type(addDraft(loaded()), "d1", "name", "An").sync, "d1", "name", "Ann");
    expect(edited.pendingChanged).toEqual([{ path: orders, rowKey: "d1", colId: null }]);
    expect(commitOut(edited.sync)).toBeNull();
    expect(drafts(edited.sync)).toEqual([{ rowKey: "d1", values: { name: "Ann" }, state: { status: "editing" } }]);

    // Sent at once, or waiting behind another commit.
    const waiting = submitted(type(loaded(), "a", "total", 1).sync).sync;
    expect(cellsOut(waiting)).toEqual(["a.total=1"]);
    for (const sync of [submitted().sync, waiting]) {
      expect(drafts(sync)).toEqual([{ rowKey: "d1", values: { name: "Ann" }, state: { status: "saving" } }]);
      expect(type(sync, "d1", "name", "Bo").sync).toBe(sync);
      expect(DataSync.removeRows(sync, orders, [{ rowKey: "d1", row: {} }]).sync).toBe(sync);
    }
    // An edit of other rows with it, such as a paste, leaves it out.
    const pasted = DataSync.write(submitted().sync, orders, [edit("d1", "name", "Bo"), edit("a", "name", "Bo")]);
    expect(pasted.pendingChanged).toEqual([{ path: orders, rowKey: "a", colId: "name" }]);
    expect(drafts(pasted.sync)).toMatchObject([{ values: { name: "Ann" } }]);
  });

  it("becomes a row of the level under the key the data source gives, which renames it", () => {
    const { sync } = submitted(fetching());
    expect(commitOut(sync)?.writes).toEqual([{ kind: "insert", node: newRow("d1", { name: "Ann" }) }]);
    const node = newRow("7", { name: "Ann", total: 0 });
    const answered = DataSync.commitAnswered(sync, [{ status: "fulfilled", value: { node } }]);
    expect(answered).toMatchObject({
      renamed: [{ path: orders, from: RowId.createForEntity(orders, "d1"), to: RowId.createForEntity(orders, "7") }],
      saved: [{ kind: "insert", path: orders, node }],
      pendingChanged: [{ path: orders, rowKey: "d1", colId: null }],
      report: [{ kind: "promiseEnded", promiseId: 5, outcome: "saved" }],
    });
    expect(drafts(answered.sync)).toEqual([]);
    expect(DataSync.fetchOut(answered.sync, DataSync.topListOf(orders))?.savedMeanwhile).toEqual(answered.saved);

    const sameKey = DataSync.commitAnswered(sync, [{ status: "fulfilled", value: { node: newRow("d1") } }]);
    expect(sameKey.renamed).toEqual([]);
  });

  it("is saved when the cursor leaves it if it was touched; if not, it goes when the user made it and stays when the host did", () => {
    const touched = type(addDraft(loaded()), "d1", "name", "Ann").sync;
    expect(DataSync.hasUnfinishedWrites(touched)).toBe(true);
    expect(cellsOut(DataSync.leftDraft(touched, orders, "d1").sync)).toEqual(["insert"]);

    const byUser = addDraft(loaded());
    expect(DataSync.hasUnfinishedWrites(byUser)).toBe(false);
    expect(DataSync.leftDraft(byUser, orders, "d1").sync.writes).toEqual([]);
    const byHost = addDraft(loaded(), "host");
    expect(DataSync.leftDraft(byHost, orders, "d1").sync).toBe(byHost);
  });

  it("is saved when its level closes if it was touched, and dropped if not, whoever made it", () => {
    let sync = addDraft(addDraft(addDraft(loaded()), "user", "d2"), "host", "d3");
    sync = DataSync.close(type(sync, "d2", "name", "Bo").sync, orders).sync;
    expect(drafts(sync)).toMatchObject([{ rowKey: "d2", state: { status: "saving" } }]);
    expect(cellsOut(sync)).toEqual(["insert"]);
  });

  it("is dropped by a remove when it was not sent, which ends the remove's promise", () => {
    const removed = DataSync.removeRows(type(addDraft(loaded()), "d1", "name", "Ann").sync, orders, [{ rowKey: "d1", row: {}, promiseId: 6 }]);
    expect(drafts(removed.sync)).toEqual([]);
    expect(commitOut(removed.sync)).toBeNull();
    expect(removed.report).toEqual([{ kind: "promiseEnded", promiseId: 6, outcome: "cancelled" }]);
  });

  it("ends its promise as disposed when the grid is disposed before the answer", () => {
    expect(promisesEnded(DataSync.dispose(submitted().sync))).toEqual([{ kind: "promiseEnded", promiseId: 5, outcome: "disposed" }]);
  });
});

describe("a remove", () => {
  const rows = [
    { rowKey: "a", row: { total: 1 }, promiseId: 5 },
    { rowKey: "b", row: { total: 2 }, promiseId: 6 },
  ];

  it("hides its rows at once and takes them from the rows as each is saved, after the writes made before it", () => {
    const written = type(type(loaded(), "z", "total", 1).sync, "a", "total", 9).sync;
    const removed = DataSync.removeRows(written, orders, rows);
    expect(removed.pendingChanged).toEqual(["a", "b"].map((rowKey) => ({ path: orders, rowKey, colId: null })));
    expect([...DataSync.pendingAt(removed.sync, orders).removes.keys()]).toEqual(["a", "b"]);

    let { sync } = DataSync.commitAnswered(removed.sync, [SAVED]);
    expect(cellsOut(sync)).toEqual(["a.total=9"]);
    ({ sync } = DataSync.commitAnswered(sync, [SAVED]));
    for (const { rowKey, promiseId } of rows) {
      expect(commitOut(sync)?.writes).toEqual([{ kind: "remove", rowKey }]);
      const answered = DataSync.commitAnswered(sync, [SAVED]);
      expect(answered.saved).toEqual([{ kind: "remove", path: orders, rowKey }]);
      expect(answered.report).toEqual([{ kind: "promiseEnded", promiseId, outcome: "saved" }]);
      ({ sync } = answered);
    }
    expect(DataSync.pendingAt(sync, orders).removes.size).toBe(0);
  });
});
