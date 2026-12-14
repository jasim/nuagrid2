import { describe, expect, it, vi } from "vitest";
import { makeEntityRowId, rootPath } from "../../core/shared";
import { Invalidation, scopes, topics, type Topic } from "../../projections";
import { createSnapshotStore } from "./snapshot-store";

const root = rootPath("orders");
const r1 = makeEntityRowId(root, "r1");
const r2 = makeEntityRowId(root, "r2");

describe("SnapshotStore invariants", () => {
  it("preserves snapshot identity when a projection is shallow-equal and wakes only on real change", () => {
    type State = { value: number; tag: string };
    const store = createSnapshotStore<State>({
      // Always returns a fresh object to exercise shallowEqual gating.
      project: (state, _topic) =>
        ({ value: state.value, tag: state.tag }) as never,
    });

    const cellTopic: Topic<{ value: number; tag: string }> = {
      t: "cell",
      level: 1,
      row: r1,
      col: "a",
    };

    const s0: State = { value: 1, tag: "ok" };
    const snap0 = store.getSnapshot(s0, cellTopic);
    const listener = vi.fn();
    store.subscribe(s0, cellTopic, listener);

    const changes = Invalidation.of(scopes.everyCell(1));

    // Fresh object, identical fields: no wake-up, same snapshot reference.
    store.notify({ value: 1, tag: "ok" }, changes);
    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot({ value: 1, tag: "ok" }, cellTopic)).toBe(snap0);

    // Changed field: wakes once and updates cached reference.
    const s1: State = { value: 2, tag: "ok" };
    store.notify(s1, changes);
    expect(listener).toHaveBeenCalledTimes(1);
    const snap1 = store.getSnapshot(s1, cellTopic);
    expect(snap1).not.toBe(snap0);
    expect(snap1).toEqual({ value: 2, tag: "ok" });
  });

  it("only projects topics inside invalidated scopes and wakes overlapping scopes at most once", () => {
    const projectLog: Topic[] = [];
    const store = createSnapshotStore<number>({
      project: (version, topic) => {
        projectLog.push(topic);
        return { version } as never;
      },
    });

    const l1Row1: Topic = { t: "row", level: 1, row: r1 };
    const l1Row1CellA: Topic = { t: "cell", level: 1, row: r1, col: "a" };
    const l1Row1CellB: Topic = { t: "cell", level: 1, row: r1, col: "b" };
    const l1Row2CellA: Topic = { t: "cell", level: 1, row: r2, col: "a" };
    const l2CellA: Topic = { t: "cell", level: 2, row: r1, col: "a" };

    const calls = new Map<Topic, number>();
    for (const topic of [l1Row1, l1Row1CellA, l1Row1CellB, l1Row2CellA, l2CellA]) {
      calls.set(topic, 0);
      store.subscribe(0, topic, () =>
        calls.set(topic, (calls.get(topic) ?? 0) + 1),
      );
    }
    projectLog.length = 0;

    // Overlapping scopes on level 1: everyRow + exact row(1, r1), and rowCells(1, r1).
    // Level 2 and level 1's r2 cells must never be projected.
    const changes = Invalidation.of(
      scopes.everyRow(1),
      topics.row(1, r1),
      scopes.rowCells(1, r1),
    );

    store.notify(1, changes);

    expect(calls.get(l1Row1)).toBe(1);
    expect(calls.get(l1Row1CellA)).toBe(1);
    expect(calls.get(l1Row1CellB)).toBe(1);
    expect(calls.get(l1Row2CellA)).toBe(0);
    expect(calls.get(l2CellA)).toBe(0);

    expect(projectLog).not.toContainEqual(l1Row2CellA);
    expect(projectLog).not.toContainEqual(l2CellA);
  });

  it("drops unused snapshots on cleanup and guards against stale double-unsubscribe", () => {
    const projectSpy = vi.fn((version: number, _topic: Topic<unknown>) => ({
      version,
    }));
    const store = createSnapshotStore<number>({
      project: projectSpy as never,
    });

    const orphan: Topic = { t: "grid" };
    const active: Topic = { t: "cursor" };

    // Orphan read without subscribe must be evicted by dropUnusedSnapshots.
    store.getSnapshot(0, orphan);
    const activeListener = vi.fn();
    const unsub1 = store.subscribe(0, active, activeListener);
    store.dropUnusedSnapshots();
    projectSpy.mockClear();

    store.notify(1, Invalidation.of(topics.grid(), topics.cursor()));
    expect(projectSpy).toHaveBeenCalledTimes(1);
    expect(projectSpy).toHaveBeenCalledWith(1, active);
    expect(activeListener).toHaveBeenCalledTimes(1);

    // Unsubscribe, re-subscribe a new listener at the same topic, then call
    // the stale unsubscribe again: must NOT remove the new subscription.
    unsub1();
    const replacementListener = vi.fn();
    store.subscribe(1, active, replacementListener);
    unsub1();

    store.notify(2, Invalidation.of(topics.cursor()));
    expect(replacementListener).toHaveBeenCalledTimes(1);
  });

  it("isolates throwing listeners, respects mid-delivery unsubscribe, and clears cleanly", () => {
    const errors: unknown[] = [];
    const store = createSnapshotStore<number>({
      project: (version) => ({ version }) as never,
      onListenerError: (error) => errors.push(error),
    });

    const topic: Topic = { t: "grid" };
    const boom = new Error("listener failed");
    const calls: string[] = [];

    let unsubRemoved = () => {};
    store.subscribe(0, topic, () => {
      calls.push("first");
      unsubRemoved();
      throw boom;
    });
    unsubRemoved = store.subscribe(0, topic, () => calls.push("removed"));
    store.subscribe(0, topic, () => calls.push("last"));

    store.notify(1, Invalidation.of(topics.grid()));
    expect(calls).toEqual(["first", "last"]);
    expect(errors).toEqual([boom]);

    // clear() deactivates all listeners so later notifications do nothing.
    store.clear();
    store.notify(2, Invalidation.of(topics.grid()));
    expect(calls).toEqual(["first", "last"]);
  });
});
