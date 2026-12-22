import { describe, expect, it } from "vitest";
import { LevelPath } from "../shared";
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
    expect(DataSync.markStale(closed, lines)).toEqual({ sync: closed, stale: [], report: [] });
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
