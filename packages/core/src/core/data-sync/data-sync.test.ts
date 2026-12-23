import { describe, expect, it } from "vitest";
import { LevelPath, type ColId, type CommitResult, type PendingWrites, RowId, type RowKey } from "../shared";
import { DataSync, type SyncTransition } from "./index";

const orders = LevelPath.root("orders");
const lines = LevelPath.child(orders, "1", "lines");
const error = new Error("503");

const create = (refreshDelayMilliseconds: number | null = 5_000, shapes = {}) =>
  DataSync.create({ refreshDelayMilliseconds, shapes });
/** The level just opened and its first fetch sent, as for a shown level. */
const fetching = (path = orders) => DataSync.fetchStale(DataSync.open(create(), path).sync, path).sync;
const loaded = () => DataSync.rowsFetched(fetching(), orders).sync;
const load = (sync: DataSync, path = orders) => DataSync.loadAt(sync, DataSync.topListOf(path));
/** The stamps of the fetches out for a level. */
const stampsOut = (sync: DataSync, path = orders) => DataSync.requestsOut(sync, path).fetches.map(({ stamp }) => stamp);

const edit = (rowKey: RowKey, colId: ColId, value: unknown) => ({
  rowKey,
  colId,
  value,
  rowValues: { [colId]: "before" },
});
/** The user types one value in a cell. */
const type = (sync: DataSync, rowKey: RowKey, colId: ColId, value: unknown, path = orders) =>
  DataSync.write(sync, path, [edit(rowKey, colId, value)]);
const SAVED: CommitResult = { status: "saved" };
const REFUSED: CommitResult = { status: "refused", reason: "too low" };
const UNCLEAR: CommitResult = { status: "unclear", reason: "timeout" };
const commitOut = (sync: DataSync) => DataSync.gridRequestsOut(sync).commit;
/** The cells in the commit that is out, as `rowKey.colId=value`. */
const cellsOut = (sync: DataSync) =>
  (commitOut(sync)?.operations ?? []).map((operation) =>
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

describe("one fetch is out for a list at a time", () => {
  it("sends one, for the whole list, however often a stale list is asked for", () => {
    const opened = DataSync.open(create(), orders);
    expect(opened.stalePaths).toEqual([orders]);
    expect(stampsOut(opened.sync)).toEqual([]);

    const sent = DataSync.fetchStale(opened.sync, orders);
    expect(sent).toMatchObject({ stalePaths: [], changes: [{ kind: "load", path: orders }] });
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
    expect(promisesEnded(DataSync.rowsFetched(again.sync, orders))).toEqual([
      { kind: "promiseEnded", promiseId: 9, outcome: "ready" },
    ]);
  });

  it("keeps the fetches of two levels apart, and forgets a level that closes", () => {
    const both = DataSync.fetchStale(DataSync.open(fetching(), lines).sync, lines).sync;
    expect(stampsOut(both, lines)).not.toEqual(stampsOut(both));
    const closed = DataSync.close(both, lines).sync;
    expect(load(closed, lines)).toBeUndefined();
    expect(stampsOut(closed)).toEqual(stampsOut(both));
    expect(DataSync.markStale(closed, lines)).toMatchObject({ stalePaths: [], changes: [] });
    expect(DataSync.markStale(closed, lines).sync).toBe(closed);
  });
});

describe("a list has one stale mark", () => {
  it("is set by markStale and cleared by sending a fetch", () => {
    const marked = DataSync.markStale(loaded(), orders);
    expect(marked.stalePaths).toEqual([orders]);
    expect(stampsOut(marked.sync)).toEqual([]);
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
    expect(stampsOut(changed.sync)).toEqual(stampsOut(out));

    for (const answered of [
      DataSync.rowsFetched(changed.sync, orders),
      DataSync.rowsFetchFailed(changed.sync, orders, error),
    ]) {
      expect(answered.stalePaths).toEqual([orders]);
      const more = DataSync.fetchStale(answered.sync, orders).sync;
      expect(stampsOut(more)).toHaveLength(1);
      expect(DataSync.rowsFetched(more, orders).stalePaths).toEqual([]);
    }
  });

  it("waits in a level that nobody asks to fetch, as a hidden one, however often it is set", () => {
    const marked = DataSync.markStale(DataSync.markStale(loaded(), orders).sync, orders);
    expect(stampsOut(marked.sync)).toEqual([]);
    expect(marked.stalePaths).toEqual([orders]);
    expect(stampsOut(DataSync.fetchStale(marked.sync, orders).sync)).toHaveLength(1);
  });
});

describe("a failed fetch", () => {
  it("shows its error and is not sent again until the list is marked stale or refetchImmediate asks", () => {
    const failed = DataSync.rowsFetchFailed(fetching(), orders, error);
    expect(failed).toMatchObject({ stalePaths: [], changes: [{ kind: "load", path: orders, error }] });
    expect(load(failed.sync)).toEqual({ status: "error", error });
    expect(DataSync.fetchStale(failed.sync, orders).sync).toBe(failed.sync);

    const marked = DataSync.markStale(failed.sync, orders);
    expect(marked.stalePaths).toEqual([orders]);
    expect(load(marked.sync)).toEqual({ status: "error", error });
    for (const sent of [DataSync.fetchStale(marked.sync, orders), DataSync.refetchImmediate(failed.sync, orders, 7)]) {
      expect(stampsOut(sent.sync)).toHaveLength(1);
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
    expect(commitOut(written.sync)).toMatchObject({
      path: orders,
      operations: [{ kind: "set", rowKey: "a", colId: "total", value: 20, valuesBefore: { total: "before" } }],
    });
    expect(DataSync.hasUnfinishedWrites(written.sync)).toBe(true);

    const answered = DataSync.commitAnswered(written.sync, [SAVED]);
    expect(answered.saved).toEqual([{ kind: "values", path: orders, rowKey: "a", values: { total: 20 } }]);
    expect(answered.pendingChanged).toEqual(written.pendingChanged);
    expect(pendingCellsOf(DataSync.pendingAt(answered.sync, orders))).toEqual({});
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
    expect(pendingCellsOf(DataSync.pendingAt(sync, orders))).toEqual({
      "b.total": [2, "saving"],
      "a.total": [11, "saving"],
    });

    sync = DataSync.commitAnswered(sync, [SAVED]).sync;
    expect(pendingCellsOf(DataSync.pendingAt(sync, orders))).toMatchObject({ "a.total": [11, "saving"] });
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
    expect(pendingCellsOf(DataSync.pendingAt(DataSync.open(answered.sync, lines).sync, lines))).toEqual({
      "y.sku": ["S2", "saving"],
    });
  });

  it("sends nothing after dispose", () => {
    const { sync } = DataSync.dispose(type(type(loaded(), "a", "total", 1).sync, "b", "total", 2).sync);
    expect(commitOut(sync)).toBeNull();
    expect(DataSync.commitAnswered(sync, [SAVED]).sync).toBe(sync);
  });
});

describe("a confirmed save goes into the rows and onto a fetch that is out", () => {
  const savedMeanwhile = (sync: DataSync, path = orders) =>
    DataSync.fetchOut(sync, DataSync.topListOf(path))?.savedMeanwhile;

  it("is on the fetch that was out, but not on one sent later", () => {
    const answered = DataSync.commitAnswered(type(fetching(), "a", "total", 20).sync, [SAVED]);
    expect(answered.saved).toHaveLength(1);
    expect(savedMeanwhile(answered.sync)).toEqual(answered.saved);
    // The save neither replaces that fetch nor asks for another.
    expect(stampsOut(answered.sync)).toEqual(stampsOut(fetching()));
    expect(DataSync.rowsFetched(answered.sync, orders).stalePaths).toEqual([]);

    const replaced = DataSync.refetchImmediate(answered.sync, orders, 7).sync;
    expect(savedMeanwhile(replaced)).toEqual([]);
  });

  it("has what the data source says the row, the master row and the chrome rows now hold", () => {
    const both = DataSync.fetchStale(DataSync.open(fetching(), lines).sync, lines).sync;
    const chromeRows = [{ rowKey: "sum", values: { price: 9 } }];
    const value = { values: { price: 5, tax: 1 }, parentValues: { total: 9 }, chromeRows };
    const answered = DataSync.commitAnswered(type(both, "x", "sku", "S1", lines).sync, [{ status: "saved", value }]);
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
    const { saved } = DataSync.commitAnswered(closed, [{ status: "saved", value: { parentValues: { total: 9 } } }]);
    expect(saved).toEqual([{ kind: "values", path: orders, rowKey: "1", values: { total: 9 } }]);
  });
});

describe("a new row is read-only while it is being saved", () => {
  const newRow = (rowKey: RowKey, values = {}) => ({ rowKey, levelName: "orders", values });
  const addDraft = (sync: DataSync, origin: "user" | "host" = "user", rowKey = "d1") =>
    DataSync.addDraft(sync, orders, newRow(rowKey), origin).sync;
  const drafts = (sync: DataSync) => DataSync.pendingAt(sync, orders).drafts;
  /** A draft with a cell typed in it, submitted, with promise 5. */
  const submitted = (sync = loaded()) =>
    DataSync.submitDraft(type(addDraft(sync), "d1", "name", "Ann").sync, orders, "d1", 5);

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
      expect(DataSync.removeRows(sync, orders, [{ rowKey: "d1", rowValues: {} }]).sync).toBe(sync);
    }
    // An edit of other rows with it, such as a paste, leaves it out.
    const pasted = DataSync.write(submitted().sync, orders, [edit("d1", "name", "Bo"), edit("a", "name", "Bo")]);
    expect(pasted.pendingChanged).toEqual([{ path: orders, rowKey: "a", colId: "name" }]);
    expect(drafts(pasted.sync)).toMatchObject([{ values: { name: "Ann" } }]);
  });

  it("becomes a row of the level under the key the data source gives, which renames it", () => {
    const { sync } = submitted(fetching());
    expect(commitOut(sync)?.operations).toEqual([{ kind: "insert", node: newRow("d1", { name: "Ann" }) }]);
    const node = newRow("7", { name: "Ann", total: 0 });
    const answered = DataSync.commitAnswered(sync, [{ status: "saved", value: { node } }]);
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
        operation: { kind: "insert", node: { rowKey: "d1" } },
        saved: { kind: "insert", node },
      },
    ]);
    expect(promisesEnded(answered)).toEqual([{ kind: "promiseEnded", promiseId: 5, outcome: "saved" }]);
    expect(drafts(answered.sync)).toEqual([]);
    expect(DataSync.fetchOut(answered.sync, DataSync.topListOf(orders))?.savedMeanwhile).toEqual(answered.saved);

    const sameKey = DataSync.commitAnswered(sync, [{ status: "saved", value: { node: newRow("d1") } }]);
    expect(sameKey.renamed).toEqual([]);
  });

  it("is saved when the cursor leaves it if it was touched; if not, it goes when the user made it and stays when the host did", () => {
    const touched = type(addDraft(loaded()), "d1", "name", "Ann").sync;
    expect(DataSync.hasUnfinishedWrites(touched)).toBe(true);
    expect(cellsOut(DataSync.leaveDraft(touched, orders, "d1").sync)).toEqual(["insert"]);

    const byUser = addDraft(loaded());
    expect(DataSync.hasUnfinishedWrites(byUser)).toBe(false);
    expect(DataSync.leaveDraft(byUser, orders, "d1").sync.writes).toEqual([]);
    const byHost = addDraft(loaded(), "host");
    expect(DataSync.leaveDraft(byHost, orders, "d1").sync).toBe(byHost);
  });

  it("is saved when its level closes if it was touched, and dropped if not, whoever made it", () => {
    let sync = addDraft(addDraft(addDraft(loaded()), "user", "d2"), "host", "d3");
    sync = DataSync.close(type(sync, "d2", "name", "Bo").sync, orders).sync;
    expect(drafts(sync)).toMatchObject([{ rowKey: "d2", state: { status: "saving" } }]);
    expect(cellsOut(sync)).toEqual(["insert"]);
  });

  it("is dropped by a remove when it was not sent, which ends the remove's promise", () => {
    const removed = DataSync.removeRows(type(addDraft(loaded()), "d1", "name", "Ann").sync, orders, [
      { rowKey: "d1", rowValues: {}, promiseId: 6 },
    ]);
    expect(drafts(removed.sync)).toEqual([]);
    expect(commitOut(removed.sync)).toBeNull();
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

  it("hides its rows at once and takes them from the rows as each is saved, after the writes made before it", () => {
    const written = type(type(loaded(), "z", "total", 1).sync, "a", "total", 9).sync;
    const removed = DataSync.removeRows(written, orders, rows);
    expect(removed.pendingChanged).toEqual(["a", "b"].map((rowKey) => ({ path: orders, rowKey, colId: null })));
    expect([...DataSync.pendingAt(removed.sync, orders).removes.keys()]).toEqual(["a", "b"]);

    let { sync } = DataSync.commitAnswered(removed.sync, [SAVED]);
    expect(cellsOut(sync)).toEqual(["a.total=9"]);
    ({ sync } = DataSync.commitAnswered(sync, [SAVED]));
    for (const { rowKey, promiseId } of rows) {
      expect(commitOut(sync)?.operations).toEqual([{ kind: "remove", rowKey }]);
      const answered = DataSync.commitAnswered(sync, [SAVED]);
      expect(answered.saved).toEqual([{ kind: "remove", path: orders, rowKey }]);
      expect(promisesEnded(answered)).toEqual([{ kind: "promiseEnded", promiseId, outcome: "saved" }]);
      ({ sync } = answered);
    }
    expect(DataSync.pendingAt(sync, orders).removes.size).toBe(0);
  });
});

describe("a failed save stays, marked, until the user acts", () => {
  const written = () => DataSync.write(loaded(), orders, [edit("a", "total", -5)]).sync;
  /** Orders and the lines under one of them, both loaded, with a cell of the lines being saved. */
  const writtenBelow = () => {
    const both = DataSync.rowsFetched(DataSync.fetchStale(DataSync.open(loaded(), lines).sync, lines).sync, lines).sync;
    return type(both, "x", "sku", "S1", lines).sync;
  };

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
      expect(commitOut(sync)).toBeNull();
      expect(DataSync.hasUnfinishedWrites(sync)).toBe(true);
    }
  });

  it("marks the level and those above it stale when it is unclear, and marks nothing when it is refused", () => {
    expect(DataSync.commitAnswered(writtenBelow(), [REFUSED]).stalePaths).toEqual([]);
    expect(DataSync.commitAnswered(writtenBelow(), [UNCLEAR]).stalePaths).toEqual([lines, orders]);
    // A closed level's reaches the open ones above.
    expect(DataSync.commitAnswered(DataSync.close(writtenBelow(), lines).sync, [UNCLEAR]).stalePaths).toEqual([orders]);

    // A fetch that is out may have been read before the save, so one more follows it.
    const out = DataSync.refetchImmediate(written(), orders, 7).sync;
    const answered = DataSync.commitAnswered(out, [UNCLEAR]);
    expect(answered.stalePaths).toEqual([]);
    expect(DataSync.rowsFetched(answered.sync, orders).stalePaths).toEqual([orders]);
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

  it("is retried or cancelled by its path and id after its level closed", () => {
    const failed = DataSync.commitAnswered(DataSync.close(writtenBelow(), lines).sync, [REFUSED]).sync;
    const [{ id, operation }] = DataSync.failedWrites(failed);
    expect(operation).toMatchObject({ rowKey: "x", valuesBefore: { sku: "before" } });
    expect(cellsOut(DataSync.retryWrite(failed, lines, id).sync)).toEqual(["x.sku=S1"]);
    expect(DataSync.cancelWrite(failed, lines, id).sync.writes).toEqual([]);
  });

  it("lets a new row that failed be changed, and saves it as it then is", () => {
    const node = { rowKey: "d1", levelName: "orders", values: { name: "Ann" } };
    const { sync } = DataSync.submitDraft(DataSync.addDraft(loaded(), orders, node, "host").sync, orders, "d1", 5);
    const failed = DataSync.commitAnswered(sync, [REFUSED]);
    expect(promisesEnded(failed)).toEqual([{ kind: "promiseEnded", promiseId: 5, outcome: "refused" }]);

    const edited = type(failed.sync, "d1", "name", "Bo").sync;
    expect(DataSync.pendingAt(edited, orders).drafts).toEqual([
      { rowKey: "d1", values: { name: "Bo" }, state: { status: "refused", reason: "too low" } },
    ]);
    // Leaving the row does not send it again: the user asks for that.
    expect(DataSync.leaveDraft(edited, orders, "d1").sync).toBe(edited);
    const retried = DataSync.retryWrite(edited, orders, DataSync.failedWrites(edited)[0].id).sync;
    expect(commitOut(retried)?.operations).toEqual([{ kind: "insert", node: { ...node, values: { name: "Bo" } } }]);
  });

  it("lists a remove that failed with the row as last shown, and the row is shown again with its mark", () => {
    const { sync } = DataSync.removeRows(loaded(), orders, [{ rowKey: "a", rowValues: { total: 1 }, promiseId: 5 }]);
    const failed = DataSync.commitAnswered(sync, [UNCLEAR]);
    expect(promisesEnded(failed)).toEqual([{ kind: "promiseEnded", promiseId: 5, outcome: "unclear" }]);
    expect(DataSync.failedWrites(failed.sync)).toMatchObject([
      { operation: { kind: "remove", rowKey: "a" }, removedRowValues: { total: 1 } },
    ]);
    expect(DataSync.pendingAt(failed.sync, orders).removes.get("a")).toEqual({ status: "unclear", reason: "timeout" });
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
      expect(commitOut(removed)?.operations).toEqual([{ kind: "remove", rowKey: "a" }]);
    }
  });

  it("keeps one whose newer writes are to other cells", () => {
    const written = type(type(loaded(), "a", "total", -5).sync, "a", "name", "Ann").sync;
    expect(DataSync.failedWrites(DataSync.commitAnswered(written, [REFUSED]).sync)).toHaveLength(1);
  });
});

describe("a level reads its rows again a while after a save", () => {
  const timer = (sync: DataSync, path = orders) => DataSync.requestsOut(sync, path).timer;
  /** Orders and the lines of one, both loaded, from a data source with this delay and these shapes. */
  const bothLoaded = (refreshDelayMilliseconds?: number | null, shapes = {}) =>
    [orders, lines].reduce(
      (sync, path) => DataSync.rowsFetched(DataSync.fetchStale(DataSync.open(sync, path).sync, path).sync, path).sync,
      create(refreshDelayMilliseconds, shapes),
    );
  const saveLine = (sync: DataSync, value: unknown = "S1") =>
    DataSync.commitAnswered(type(sync, "x", "sku", value, lines).sync, [SAVED]);

  it("asks for a timer for the level and those above it, a new one after each save, and marks a level stale when its timer is over", () => {
    const once = saveLine(bothLoaded());
    expect(once.stalePaths).toEqual([]);
    expect(once.changes).toEqual(expect.arrayContaining([lines, orders].map((path) => ({ kind: "requests", path }))));
    for (const path of [lines, orders]) expect(timer(once.sync, path)).toMatchObject({ delayMilliseconds: 5_000 });

    const twice = saveLine(once.sync, "S2").sync;
    for (const path of [lines, orders]) expect(timer(twice, path)?.since).not.toBe(timer(once.sync, path)?.since);

    const due = DataSync.refreshDue(twice, lines);
    expect(due).toMatchObject({ stalePaths: [lines], changes: [{ kind: "requests", path: lines }] });
    expect(timer(due.sync, lines)).toBeNull();
    expect(timer(due.sync)).toEqual(timer(twice));
    expect(DataSync.refreshDue(due.sync, lines).sync).toBe(due.sync);
  });

  it("is no longer waited for once a fetch is sent, but still is after the answer to one sent before the save", () => {
    const out = DataSync.refetchImmediate(bothLoaded(), lines, 7).sync;
    const saved = saveLine(out).sync;
    const answered = DataSync.rowsFetched(saved, lines);
    expect(answered.stalePaths).toEqual([]);
    expect(timer(answered.sync, lines)).toEqual(timer(saved, lines));
    expect(timer(answered.sync, lines)).not.toBeNull();

    expect(timer(DataSync.refetchImmediate(saved, lines, 8).sync, lines)).toBeNull();
  });

  it("does not follow a save that failed", () => {
    for (const result of [REFUSED, UNCLEAR]) {
      const { sync } = DataSync.commitAnswered(type(bothLoaded(), "x", "sku", "S1", lines).sync, [result]);
      for (const path of [lines, orders]) expect(timer(sync, path)).toBeNull();
    }
  });

  it("never comes when the data source has no delay, and an unclear save still marks the levels stale at once", () => {
    const { sync } = saveLine(bothLoaded(null));
    for (const path of [lines, orders]) expect(timer(sync, path)).toBeNull();
    expect(DataSync.commitAnswered(type(sync, "x", "sku", "S2", lines).sync, [UNCLEAR]).stalePaths).toEqual([
      lines,
      orders,
    ]);
  });

  it("leaves out a level whose values no save below it changes", () => {
    const shapes = { orders: { isRefetchedOnChildWrite: false } };
    const { sync } = saveLine(bothLoaded(5_000, shapes));
    expect(timer(sync, lines)).not.toBeNull();
    expect(timer(sync)).toBeNull();
    expect(DataSync.commitAnswered(type(sync, "x", "sku", "S2", lines).sync, [UNCLEAR]).stalePaths).toEqual([lines]);
    // A save of its own rows does change it.
    expect(timer(DataSync.commitAnswered(type(sync, "a", "total", 1).sync, [SAVED]).sync)).not.toBeNull();
  });

  it("goes with its level, and a save after that reaches the levels above", () => {
    const closed = DataSync.close(type(saveLine(bothLoaded()).sync, "x", "sku", "S2", lines).sync, lines).sync;
    expect(timer(closed, lines)).toBeNull();
    const answered = DataSync.commitAnswered(closed, [SAVED]).sync;
    expect(timer(answered, lines)).toBeNull();
    expect(timer(answered)?.since).not.toBe(timer(closed)?.since);
    expect(timer(DataSync.dispose(answered).sync)).toBeNull();
  });
});
