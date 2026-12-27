import { describe, expect, it, vi } from "vitest";
import { LevelPath, RowId } from "../../core/shared";
import { Invalidation, topicSets, topics, type Topic } from "../../selectors";
import { createSnapshotStore } from "./snapshot-store";

const root = LevelPath.root("orders");
const r1 = RowId.createForEntity(root, "r1");
const r2 = RowId.createForEntity(root, "r2");
// A row with r1's key on another level.
const lines = LevelPath.child(root, "r1", "lines");
const linesR1 = RowId.createForEntity(lines, "r1");

describe("SnapshotStore invariants", () => {
  it("preserves snapshot identity when a view is shallow-equal and wakes only on real change", () => {
    type State = { value: number; tag: string };
    const store = createSnapshotStore<State>({
      // Always returns a fresh object to exercise shallowEquals gating.
      select: (state, _topic) => ({ value: state.value, tag: state.tag }) as never,
    });

    const cellTopic: Topic<{ value: number; tag: string }> = {
      kind: "cell",
      rowId: r1,
      colId: "a",
    };

    const s0: State = { value: 1, tag: "ok" };
    const snapshotBefore = store.getSnapshot(s0, cellTopic);
    const listener = vi.fn();
    store.subscribe(s0, cellTopic, listener);

    const invalidation = Invalidation.create([topicSets.cellsOfRow(r1)]);

    // Fresh object, identical fields: no wake-up, same snapshot reference.
    store.notify({ value: 1, tag: "ok" }, invalidation);
    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot({ value: 1, tag: "ok" }, cellTopic)).toBe(snapshotBefore);

    // Changed field: wakes once and updates cached reference.
    const s1: State = { value: 2, tag: "ok" };
    store.notify(s1, invalidation);
    expect(listener).toHaveBeenCalledTimes(1);
    const snapshotAfter = store.getSnapshot(s1, cellTopic);
    expect(snapshotAfter).not.toBe(snapshotBefore);
    expect(snapshotAfter).toEqual({ value: 2, tag: "ok" });
  });

  it("only selects invalidated topics and wakes one that is invalidated twice at most once", () => {
    const selectLog: Topic[] = [];
    const store = createSnapshotStore<number>({
      select: (version, topic) => {
        selectLog.push(topic);
        return { version } as never;
      },
    });

    const l1Row1: Topic = { kind: "row", rowId: r1 };
    const l1Row1CellA: Topic = { kind: "cell", rowId: r1, colId: "a" };
    const l1Row1CellB: Topic = { kind: "cell", rowId: r1, colId: "b" };
    const l1Row2CellA: Topic = { kind: "cell", rowId: r2, colId: "a" };
    const l2CellA: Topic = { kind: "cell", rowId: linesR1, colId: "a" };

    const calls = new Map<Topic, number>();
    for (const topic of [l1Row1, l1Row1CellA, l1Row1CellB, l1Row2CellA, l2CellA]) {
      calls.set(topic, 0);
      store.subscribe(0, topic, () => calls.set(topic, (calls.get(topic) ?? 0) + 1));
    }
    selectLog.length = 0;

    // Cell a of r1 is named twice: by itself and among the cells of r1.
    // Level 2 and level 1's r2 cells must never be selected.
    store.notify(1, Invalidation.create([topics.row(r1), topics.cell(r1, "a"), topicSets.cellsOfRow(r1)]));

    expect(calls.get(l1Row1)).toBe(1);
    expect(calls.get(l1Row1CellA)).toBe(1);
    expect(calls.get(l1Row1CellB)).toBe(1);
    expect(calls.get(l1Row2CellA)).toBe(0);
    expect(calls.get(l2CellA)).toBe(0);

    expect(selectLog).not.toContainEqual(l1Row2CellA);
    expect(selectLog).not.toContainEqual(l2CellA);
  });

  it("wakes everything watched in a level, and nothing in another, when all of the level is invalidated", () => {
    const store = createSnapshotStore<number>({
      select: (version) => ({ version }) as never,
    });
    const woken: string[] = [];
    store.subscribe(0, topics.row(r1), () => woken.push("row r1"));
    store.subscribe(0, topics.row(r2), () => woken.push("row r2"));
    store.subscribe(0, topics.rowValues(r1), () => woken.push("rowValues r1"));
    store.subscribe(0, topics.cell(r1, "a"), () => woken.push("cell r1/a"));
    store.subscribe(0, topics.row(linesR1), () => woken.push("level 2 row r1"));

    store.notify(1, Invalidation.create([topicSets.allOfLevel(root)]));

    expect(woken.sort()).toEqual(["cell r1/a", "row r1", "row r2", "rowValues r1"]);
  });

  it("drops unused snapshots on cleanup and guards against stale double-unsubscribe", () => {
    const selectSpy = vi.fn((version: number, _topic: Topic<unknown>) => ({
      version,
    }));
    const store = createSnapshotStore<number>({
      select: selectSpy as never,
    });

    const orphan: Topic = { kind: "grid" };
    const active: Topic = { kind: "cursor" };

    // Orphan read without subscribe must be evicted by dropUnusedSnapshots.
    store.getSnapshot(0, orphan);
    const activeListener = vi.fn();
    const unsubscribeFirst = store.subscribe(0, active, activeListener);
    store.dropUnusedSnapshots();
    selectSpy.mockClear();

    store.notify(1, Invalidation.create([topics.grid(), topics.cursor()]));
    expect(selectSpy).toHaveBeenCalledTimes(1);
    expect(selectSpy).toHaveBeenCalledWith(1, active);
    expect(activeListener).toHaveBeenCalledTimes(1);

    // Unsubscribe, re-subscribe a new listener at the same topic, then call
    // the stale unsubscribe again: must NOT remove the new subscription.
    unsubscribeFirst();
    const replacementListener = vi.fn();
    store.subscribe(1, active, replacementListener);
    unsubscribeFirst();

    store.notify(2, Invalidation.create([topics.cursor()]));
    expect(replacementListener).toHaveBeenCalledTimes(1);
  });

  it("reports an error from a topic's only listener without interrupting delivery", () => {
    const errors: unknown[] = [];
    const store = createSnapshotStore<number>({
      select: (version) => ({ version }) as never,
      onListenerError: (error) => errors.push(error),
    });
    const boom = new Error("only listener failed");
    const onCursor = vi.fn();
    store.subscribe(0, topics.grid(), () => {
      throw boom;
    });
    store.subscribe(0, topics.cursor(), onCursor);

    store.notify(1, Invalidation.create([topics.grid(), topics.cursor()]));

    expect(errors).toEqual([boom]);
    expect(onCursor).toHaveBeenCalledTimes(1);
  });

  it("isolates throwing listeners, respects mid-delivery unsubscribe, and clears cleanly", () => {
    const errors: unknown[] = [];
    const store = createSnapshotStore<number>({
      select: (version) => ({ version }) as never,
      onListenerError: (error) => errors.push(error),
    });

    const topic: Topic = { kind: "grid" };
    const boom = new Error("listener failed");
    const calls: string[] = [];

    let unsubscribeRemoved = () => {};
    store.subscribe(0, topic, () => {
      calls.push("first");
      unsubscribeRemoved();
      throw boom;
    });
    unsubscribeRemoved = store.subscribe(0, topic, () => calls.push("removed"));
    store.subscribe(0, topic, () => calls.push("last"));

    store.notify(1, Invalidation.create([topics.grid()]));
    expect(calls).toEqual(["first", "last"]);
    expect(errors).toEqual([boom]);

    // clear() deactivates all listeners so later notifications do nothing.
    store.clear();
    store.notify(2, Invalidation.create([topics.grid()]));
    expect(calls).toEqual(["first", "last"]);
  });
});
