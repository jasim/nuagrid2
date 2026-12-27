import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READ_ONLY } from "../../testing/source-abilities";
import type { EffectResultOf } from "../core/effects";
import { LevelPath, RowId, type CommitResult, type RowNode } from "../core/shared";
import { createGridState, transition, type GridStructure } from "../core/transition";
import { topics } from "../selectors";
import { createRuntimeShell, type EffectRunners, type RuntimeShellOptions } from "./runtime-shell";

const structure: GridStructure = {
  rootLevelName: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};
const order = (rowKey: string): RowNode => ({ rowKey, levelName: "orders", values: { customer: rowKey } });
const orders = LevelPath.root("orders");
const r1 = RowId.createForEntity(orders, "1");
const r2 = RowId.createForEntity(orders, "2");

/** Outside work that is done at once: two orders, with no lines. */
const effectRunners: EffectRunners = {
  outsideChanges: () => () => {},
  fetch({ path }, emit) {
    emit({ kind: "rowsFetched", nodes: path === orders ? [order("1"), order("2")] : [] });
    return () => {};
  },
  commit: () => () => {},
};

/** The shell over the grid's own transition, with two collapsed orders loaded. */
function startShell(options: Partial<RuntimeShellOptions> = {}) {
  const shell = createRuntimeShell({
    initialState: createGridState(structure, false, READ_ONLY),
    transition,
    effectRunners,
    ...options,
  });
  const setExpanded = (rowId: RowId, isExpanded: boolean) =>
    shell.dispatch({ do: "setDetailsExpanded", rowId, isExpanded });
  return { shell, setExpanded, refetchWhenShown: () => shell.dispatch({ do: "refetchWhenShown", path: orders }) };
}

/** The shell over fetches that are answered when the test says so, oldest first. */
function startWaitingShell(options: Partial<RuntimeShellOptions> = {}) {
  const fetches: { readonly path: LevelPath; readonly emit: (result: EffectResultOf["fetch"]) => void }[] = [];
  const started = startShell({
    effectRunners: {
      ...effectRunners,
      fetch({ path }, emit) {
        fetches.push({ path, emit });
        return () => {};
      },
    },
    ...options,
  });
  const answer = (rowKeys: readonly string[] = ["1", "2"]) =>
    fetches.shift()!.emit({ kind: "rowsFetched", nodes: rowKeys.map(order) });
  const fail = (error: Error) => fetches.shift()!.emit({ kind: "rowsFetchFailed", error });
  return { ...started, fetches, answer, fail };
}

/** What `promise` came to by now, or "waiting". */
const nowOf = (promise: Promise<unknown>) =>
  Promise.race([
    promise.catch((error: unknown) => ({ rejected: error })),
    new Promise((resolve) => setTimeout(() => resolve("waiting"))),
  ]);

const reportedToEnvironment = vi.fn<(error: unknown) => void>();
beforeEach(() => {
  reportedToEnvironment.mockClear();
  vi.stubGlobal("reportError", reportedToEnvironment);
});
afterEach(() => void vi.unstubAllGlobals());

/** The grid's transition, which throws for a refetch that a command asks for. */
const crashingOnRefetch: typeof transition = (state, input) => {
  if (input.kind === "command" && input.command.do === "refetchWhenShown") throw new Error("boom");
  return transition(state, input);
};

describe("delivering what changed", () => {
  it("wakes only those who watch what changed, and leaves every other snapshot the same object", () => {
    const { shell, setExpanded } = startShell();
    const [first, second] = [r1, r2].map((rowId) => topics.row(rowId));
    const [onFirst, onSecond] = [vi.fn(), vi.fn()];
    shell.subscribe(first, onFirst);
    shell.subscribe(second, onSecond);
    const secondBefore = shell.getSnapshot(second);

    expect(setExpanded(r1, true)).toEqual({ ok: true });
    expect(onFirst).toHaveBeenCalledTimes(1);
    expect(shell.getSnapshot(first)?.isDetailsExpanded).toBe(true);
    expect(onSecond).not.toHaveBeenCalled();
    expect(shell.getSnapshot(second)).toBe(secondBefore);
  });

  it("waits for the end of a batch, and then wakes once for all that is different from before it", () => {
    const { shell, setExpanded } = startShell();
    const [onFirst, onSecond, onLevels] = [vi.fn(), vi.fn(), vi.fn()];
    shell.subscribe(topics.row(r1), onFirst);
    shell.subscribe(topics.row(r2), onSecond);
    shell.subscribe(topics.openLevels(), onLevels);

    shell.batch(() => {
      setExpanded(r1, true);
      setExpanded(r2, true);
      shell.batch(() => setExpanded(r2, false));
      expect(onFirst).not.toHaveBeenCalled();
      expect(shell.read(topics.row(r1))?.isDetailsExpanded).toBe(true);
    });
    expect(onFirst).toHaveBeenCalledTimes(1);
    expect(onSecond).not.toHaveBeenCalled(); // It is collapsed, as it was.
    expect(onLevels).toHaveBeenCalledTimes(1);
  });

  it("hands a batch's error to its caller, delivers what was dispatched before it, and goes on delivering", () => {
    const { shell, setExpanded } = startShell();
    const [onFirst, onSecond] = [vi.fn(), vi.fn()];
    shell.subscribe(topics.row(r1), onFirst);
    shell.subscribe(topics.row(r2), onSecond);
    const error = new Error("the host's own");

    expect(() =>
      shell.batch(() => {
        setExpanded(r1, true);
        throw error;
      }),
    ).toThrow(error);
    expect(onFirst).toHaveBeenCalledTimes(1);
    expect(shell.getSnapshot(topics.row(r1))?.isDetailsExpanded).toBe(true);

    setExpanded(r2, true);
    expect(onSecond).toHaveBeenCalledTimes(1);
  });

  it("lets a listener dispatch, and delivers what that changed next", () => {
    const { shell, setExpanded } = startShell();
    const events: string[] = [];
    shell.subscribe(topics.row(r1), () => {
      events.push("first");
      expect(setExpanded(r2, true)).toEqual({ ok: true });
      events.push("dispatched");
    });
    shell.subscribe(topics.row(r2), () => events.push("second"));
    setExpanded(r1, true);
    expect(events).toEqual(["first", "dispatched", "second"]);
  });

  it("hands each dom notice to the renderer's listener, in order and after the topics", () => {
    const events: string[] = [];
    const { shell } = startShell();
    shell.subscribe(topics.cell(r2, "customer"), () => events.push("cell"));
    const remove = shell.onDomNotice(({ path, request }) =>
      events.push(`${request.kind} in ${LevelPath.serialize(path)}`),
    );

    shell.batch(() => {
      shell.dispatch({ do: "press", rowId: r1, colId: "customer", isDouble: false });
      shell.dispatch({ do: "moveCursor", to: { rowId: r2, colId: "customer" }, focus: "keep" });
    });
    const at = `in ${LevelPath.serialize(orders)}`;
    expect(events).toEqual(["cell", `focusCursor ${at}`, `reveal ${at}`]);

    remove();
    shell.dispatch({ do: "press", rowId: r1, colId: "customer", isDouble: false });
    expect(events.slice(3)).toEqual(["cell"]);
  });

  it("makes a view afresh once nobody watches it", () => {
    const { shell, setExpanded } = startShell();
    const abandoned = shell.getSnapshot(topics.row(r2)); // As a render that React gives up does.
    setExpanded(r1, true);
    expect(shell.getSnapshot(topics.row(r2))).not.toBe(abandoned);
  });
});

describe("giving `transition` its inputs", () => {
  it("reports work that throws when it is started as failed, so the grid is not left waiting for it", () => {
    const error = new Error("offline");
    const { shell } = startShell({
      effectRunners: {
        ...effectRunners,
        fetch() {
          throw error;
        },
      },
    });
    expect(shell.read(topics.level(orders))).toMatchObject({ status: "initialError", error });
  });

  it("refuses a command from inside `transition`", () => {
    const { setExpanded } = startShell({
      transition: (state, input) => {
        if (input.kind === "command") setExpanded(r2, true);
        return transition(state, input);
      },
    });
    expect(() => setExpanded(r1, true)).toThrow(/Re-entrant dispatch inside transition/);
  });
});

describe("when `transition` throws", () => {
  it("stops the grid, says so to those who draw it, cancels its work and refuses every command", () => {
    const [onFault, onError, onGrid, stopListening] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    const { shell, setExpanded, refetchWhenShown } = startShell({
      transition: crashingOnRefetch,
      effectRunners: { ...effectRunners, outsideChanges: () => stopListening },
    });
    shell.on("fault", onFault);
    shell.on("error", onError);
    shell.subscribe(topics.grid(), onGrid);

    expect(refetchWhenShown).toThrow("boom");
    expect(onFault).toHaveBeenCalledExactlyOnceWith(new Error("boom"));
    expect(onError).not.toHaveBeenCalled();
    expect(reportedToEnvironment).not.toHaveBeenCalled();
    expect(onGrid).toHaveBeenCalledTimes(1);
    expect(stopListening).toHaveBeenCalledTimes(1);
    expect(shell.read(topics.grid()).life).toBe("faulted");
    expect(shell.getSnapshot(topics.grid()).life).toBe("faulted");
    expect(() => setExpanded(r1, true)).toThrow(/faulted/i);
  });

  it("first tells the host of the errors still queued", () => {
    const { shell, fail } = startWaitingShell({ transition: crashingOnRefetch });
    const told: unknown[] = [];
    shell.on("error", (error) => told.push(error));
    shell.on("fault", (error) => told.push(error));
    const unavailable = new Error("503");
    shell.batch(() => {
      fail(unavailable);
      expect(() => shell.refetchWhenShown(orders)).toThrow("boom");
    });
    expect(told).toEqual([unavailable, new Error("boom")]);
    expect(reportedToEnvironment).not.toHaveBeenCalled();
  });

  it("first tells the host how each write ended that was answered and not told yet", () => {
    const { shell } = startShell({
      initialState: createGridState(structure, false, { writableLevelNames: ["orders"] }),
      transition: crashingOnRefetch,
      effectRunners: {
        ...effectRunners,
        commit(_effect, emit) {
          emit({ kind: "commitAnswered", results: [{ kind: "saved" }] });
          return () => {};
        },
      },
    });
    const told: string[] = [];
    shell.on("writeSaved", ({ kind }) => told.push(kind));
    shell.on("fault", () => told.push("fault"));
    shell.batch(() => {
      shell.writeCells(orders, [{ rowKey: "1", colId: "customer", value: "Contoso" }]);
      expect(() => shell.refetchWhenShown(orders)).toThrow("boom");
    });
    expect(told).toEqual(["writeSaved", "fault"]);
  });

  it("can still be disposed, and then refuses commands instead of throwing", () => {
    const { shell, setExpanded, refetchWhenShown } = startShell({ transition: crashingOnRefetch });
    expect(refetchWhenShown).toThrow("boom");
    expect(reportedToEnvironment).toHaveBeenCalledTimes(1); // Nobody listened for the fault.
    shell.dispose();
    shell.dispose();
    expect(shell.read(topics.grid()).life).toBe("disposed");
    expect(setExpanded(r1, true)).toEqual({ ok: false, refusal: { why: "disposed" } });
  });
});

describe("disposing", () => {
  it("happens once, by command or by method, tells those who draw the grid, and then nobody", () => {
    const [onGrid, onLate, onLateEvent] = [vi.fn(), vi.fn(), vi.fn()];
    const { shell } = startShell();
    shell.subscribe(topics.grid(), onGrid);

    expect(shell.dispatch({ do: "dispose" })).toEqual({ ok: true });
    shell.subscribe(topics.grid(), onLate);
    shell.on("error", onLateEvent);
    shell.reportError(new Error("late"));
    shell.dispose();
    expect(shell.dispatch({ do: "dispose" })).toMatchObject({ ok: false });
    expect(onGrid).toHaveBeenCalledTimes(1);
    expect(onLate).not.toHaveBeenCalled();
    expect(onLateEvent).not.toHaveBeenCalled();
    expect(shell.getSnapshot(topics.grid()).life).toBe("disposed");
  });
});

describe("the promise of refetchImmediate", () => {
  it("ends as ready when the rows come, and as error when the fetch fails", async () => {
    const { shell, answer, fail } = startWaitingShell();
    answer();
    const reloaded = shell.refetchImmediate(orders);
    expect(await nowOf(reloaded)).toBe("waiting");
    answer(["1"]);
    expect(await nowOf(reloaded)).toEqual({ ok: true, outcome: "ready" });

    const failed = shell.refetchImmediate(orders);
    const onError = vi.fn();
    shell.on("error", onError);
    const offline = new Error("offline");
    fail(offline);
    expect(await nowOf(failed)).toEqual({ ok: true, outcome: "error" });
    expect(onError).toHaveBeenCalledExactlyOnceWith(offline);
  });

  it("ends when the data source answers inside the call, and also when it breaks the grid or disposes it there", async () => {
    const { shell } = startShell();
    expect(await nowOf(shell.refetchImmediate(orders))).toEqual({ ok: true, outcome: "ready" });

    let onFetch = (_emit: (result: EffectResultOf["fetch"]) => void) => {};
    const start = () =>
      startShell({ effectRunners: { ...effectRunners, fetch: (_effect, emit) => (onFetch(emit), () => {}) } }).shell;
    const disposed = start();
    onFetch = () => disposed.dispose();
    expect(await nowOf(disposed.refetchImmediate(orders))).toEqual({ ok: true, outcome: "disposed" });

    onFetch = () => {};
    const faulted = start();
    const bug = new Error("a getter");
    const trap = {
      get rowKey(): string {
        throw bug;
      },
    };
    onFetch = (emit) => emit({ kind: "rowsFetched", nodes: [trap] });
    expect(await nowOf(faulted.refetchImmediate(orders))).toEqual({ rejected: bug });
  });

  it("ends as disposed when its level closes, and when the grid is disposed, in a batch too", async () => {
    const { shell, setExpanded, fetches, answer } = startWaitingShell();
    answer();
    setExpanded(r1, true);
    const lines = fetches[0].path;
    const ofLines = shell.refetchImmediate(lines);
    shell.refetchWhenShown(orders);
    fetches.at(-1)!.emit({ kind: "rowsFetched", nodes: [order("2")] });
    expect(await nowOf(ofLines)).toEqual({ ok: true, outcome: "disposed" });

    let ofOrders: Promise<unknown> | undefined;
    shell.batch(() => {
      ofOrders = shell.refetchImmediate(orders);
      shell.dispose();
    });
    expect(await nowOf(ofOrders!)).toEqual({ ok: true, outcome: "disposed" });
  });

  it("keeps how it ended, and the error, when the grid is disposed before the batch that ended it is over", async () => {
    const { shell, answer, fail } = startWaitingShell();
    answer();
    const [onError, onCursor] = [vi.fn(), vi.fn()];
    shell.on("error", onError);
    shell.on("cursorChanged", onCursor);
    const reloaded = shell.refetchImmediate(orders);
    shell.batch(() => {
      shell.dispatch({ do: "moveCursor", to: { rowId: r1 } });
      fail(new Error("offline"));
      shell.dispose();
    });
    expect(await nowOf(reloaded)).toEqual({ ok: true, outcome: "error" });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onCursor).not.toHaveBeenCalled();
  });

  it("is rejected when the grid faults, and at once after that", async () => {
    const { shell, answer, refetchWhenShown } = startWaitingShell({ transition: crashingOnRefetch });
    answer();
    const reloaded = shell.refetchImmediate(orders);
    expect(refetchWhenShown).toThrow("boom");
    expect(await nowOf(reloaded)).toEqual({ rejected: new Error("boom") });
    expect(await nowOf(shell.refetchImmediate(orders))).toEqual({ rejected: new Error("The grid has faulted") });
  });

  it("resolves with why the command was refused", async () => {
    const { shell } = startWaitingShell();
    const never = LevelPath.child(orders, "99", "lines");
    expect(await nowOf(shell.refetchImmediate(never))).toEqual({ ok: false, refusal: { why: "noSuchRow" } });
    shell.dispose();
    expect(await nowOf(shell.refetchImmediate(orders))).toEqual({ ok: false, refusal: { why: "disposed" } });
  });

  it("is answered after the topics and events, and after what their listeners queued to draw the rows", async () => {
    const { shell, answer } = startWaitingShell();
    answer();
    shell.dispatch({ do: "moveCursor", to: { rowId: r1 } });
    const events: string[] = [];
    // React queues its drawing like this when a view it shows has changed.
    shell.subscribe(topics.level(orders), () =>
      queueMicrotask(() => events.push(`${shell.read(topics.level(orders))?.rowCount} rows drawn`)),
    );
    shell.on("cursorChanged", ({ at }) => events.push(`cursor ${at}`));
    const reloaded = shell
      .refetchImmediate(orders)
      .then((outcome) => events.push(outcome.ok ? outcome.outcome : "refused"));
    const idle = shell.whenIdle().then(() => events.push("idle"));
    await nowOf(reloaded);
    events.length = 0;

    answer([]);
    await Promise.all([reloaded, idle]);
    expect(events).toEqual(["cursor none", "0 rows drawn", "ready", "idle"]);
  });
});

describe("the promises of submitDraft and removeRows", () => {
  /** The shell over two orders, in a level that takes new rows, and saves that are answered when the test says so, oldest first. */
  function startSaving(options: Partial<RuntimeShellOptions> = {}) {
    const commits: ((result: EffectResultOf["commit"]) => void)[] = [];
    const { orders: ofOrders, lines } = structure.levels;
    const taking = { ...structure, levels: { orders: { ...ofOrders, options: { canCreateDrafts: true } }, lines } };
    const { shell } = startShell({
      initialState: createGridState(taking, false, { writableLevelNames: ["orders"] }),
      effectRunners: { ...effectRunners, commit: (_effect, emit) => (commits.push(emit), () => {}) },
      ...options,
    });
    const addRow = () => {
      const reply = shell.addDraft(orders, { customer: "New" });
      if (!reply.ok) throw new Error(reply.refusal.why);
      return RowId.rowKey(reply.rowId!);
    };
    const answer = (result: CommitResult) => commits.shift()!({ kind: "commitAnswered", results: [result] });
    return { shell, addRow, answer };
  }
  const SAVED: CommitResult = { kind: "saved" };
  const REFUSED: CommitResult = { kind: "refused", reason: "in use" };

  it("ends as saved once the saved row is listed under its own key, and as refused with the row still there", async () => {
    const { shell, addRow, answer } = startSaving();
    const first = addRow();
    const saved = shell.submitDraft(orders, first);
    expect(await nowOf(saved)).toBe("waiting");
    answer({ kind: "saved", value: { node: order("3") } });
    expect(shell.read(topics.row(RowId.createForEntity(orders, "3")))).toBeDefined();
    expect(await nowOf(saved)).toEqual({ ok: true, outcome: "saved" });

    const second = addRow();
    const refused = shell.submitDraft(orders, second);
    answer(REFUSED);
    expect(await nowOf(refused)).toEqual({ ok: true, outcome: "refused" });
    expect(shell.read(topics.row(RowId.createForEntity(orders, second)))?.writeState).toEqual({
      status: "refused",
      reason: "in use",
    });
  });

  it("waits for every row that is removed, and has their outcomes in the order the rows were named", async () => {
    const { shell, addRow, answer } = startSaving();
    const unsent = addRow();
    const removed = shell.removeRows(orders, ["2", unsent, "1"]);
    answer(REFUSED);
    expect(await nowOf(removed)).toBe("waiting");
    answer(SAVED);
    expect(await nowOf(removed)).toEqual({ ok: true, outcome: ["refused", "cancelled", "saved"] });
    expect(shell.read(topics.row(r1))).toBeUndefined();
    expect(shell.read(topics.row(r2))).toBeDefined();
  });

  it("ends at once for new rows that were not sent, and for no rows, with nothing asked of the data source", async () => {
    const { shell, addRow } = startSaving();
    expect(await nowOf(shell.removeRows(orders, [addRow(), addRow()]))).toEqual({
      ok: true,
      outcome: ["cancelled", "cancelled"],
    });
    expect(await nowOf(shell.removeRows(orders, []))).toEqual({ ok: true, outcome: [] });
    expect(await nowOf(shell.whenIdle())).toBeUndefined();
  });

  it("ends as disposed with the grid, is rejected when the grid faults, and says why a command was refused", async () => {
    const start = (options?: Partial<RuntimeShellOptions>) => {
      const { shell, addRow } = startSaving(options);
      return { shell, waiting: [shell.submitDraft(orders, addRow()), shell.removeRows(orders, ["1", "2"])] };
    };
    const disposed = start();
    disposed.shell.dispose();
    expect(await Promise.all(disposed.waiting.map(nowOf))).toEqual([
      { ok: true, outcome: "disposed" },
      { ok: true, outcome: ["disposed", "disposed"] },
    ]);

    const faulted = start({ transition: crashingOnRefetch });
    expect(() => faulted.shell.refetchWhenShown(orders)).toThrow("boom");
    const rejected = { rejected: new Error("boom") };
    expect(await Promise.all(faulted.waiting.map(nowOf))).toEqual([rejected, rejected]);

    const { shell } = startSaving();
    expect(await nowOf(shell.submitDraft(orders, "1"))).toEqual({ ok: false, refusal: { why: "notADraft" } });
    expect(await nowOf(shell.removeRows(orders, ["1", "9"]))).toEqual({ ok: false, refusal: { why: "noSuchRow" } });
  });
});

describe("whenIdle", () => {
  it("resolves when no fetch is out: at once, or when the last one is answered", async () => {
    const { shell, setExpanded, answer } = startWaitingShell();
    const loaded = shell.whenIdle();
    expect(await nowOf(loaded)).toBe("waiting");
    answer();
    expect(await nowOf(loaded)).toBeUndefined();
    expect(await nowOf(shell.whenIdle())).toBeUndefined();

    setExpanded(r1, true);
    const expanded = shell.whenIdle();
    expect(await nowOf(expanded)).toBe("waiting");
    setExpanded(r1, false); // Hidden, its lines still have their fetch out.
    expect(await nowOf(expanded)).toBe("waiting");
    answer([]);
    expect(await nowOf(expanded)).toBeUndefined();

    shell.refetchWhenShown(LevelPath.child(orders, "1", "lines")); // Fetched once it is shown.
    expect(await nowOf(shell.whenIdle())).toBeUndefined();
  });

  it("does not resolve between the inputs of a batch", async () => {
    const { shell, answer } = startWaitingShell();
    answer();
    let idle: Promise<void> | undefined;
    shell.batch(() => {
      idle = shell.whenIdle(); // No fetch is out here.
      shell.refetchWhenShown(orders);
    });
    expect(await nowOf(idle!)).toBe("waiting");
    answer();
    expect(await nowOf(idle!)).toBeUndefined();
  });

  it("resolves when the grid is disposed or faults, since nothing is out then", async () => {
    const disposed = startWaitingShell();
    const waiting = disposed.shell.whenIdle();
    disposed.shell.dispose();
    expect(await nowOf(waiting)).toBeUndefined();
    expect(await nowOf(disposed.shell.whenIdle())).toBeUndefined();

    const faulted = startWaitingShell({ transition: crashingOnRefetch });
    const alsoWaiting = faulted.shell.whenIdle();
    expect(faulted.refetchWhenShown).toThrow("boom");
    expect(await nowOf(alsoWaiting)).toBeUndefined();
  });
});

describe("the events a host listens to", () => {
  it("says where the cursor is, once for each input that moved it, until the listener is removed", () => {
    const { shell } = startShell();
    const onCursor = vi.fn();
    const remove = shell.on("cursorChanged", onCursor);
    const press = (rowId: RowId) => shell.dispatch({ do: "press", rowId, colId: "customer", isDouble: false });
    press(r1);
    press(r1);
    expect(onCursor).toHaveBeenCalledExactlyOnceWith({ at: "cell", rowId: r1, colId: "customer" });
    remove();
    press(r2);
    expect(onCursor).toHaveBeenCalledTimes(1);
  });

  it("tells the error listeners of a listener that throws, and still calls the others", () => {
    const { shell, setExpanded } = startShell();
    const bug = new Error("a listener's bug");
    const throwing = () => {
      throw bug;
    };
    const [onError, onRow, onCursor] = [vi.fn(), vi.fn(), vi.fn()];
    shell.on("cursorChanged", throwing);
    shell.on("cursorChanged", onCursor);
    shell.subscribe(topics.row(r1), throwing);
    shell.subscribe(topics.row(r1), onRow);
    shell.on("error", onError);
    setExpanded(r1, true);
    shell.dispatch({ do: "press", rowId: r1, colId: "customer", isDouble: false });
    expect(onError.mock.calls).toEqual([[bug], [bug]]);
    expect(onRow).toHaveBeenCalledTimes(1);
    expect(onCursor).toHaveBeenCalledTimes(1);
    expect(reportedToEnvironment).not.toHaveBeenCalled();
  });

  it("hands reportError's error to the error listeners, or to the environment when there are none or they throw", () => {
    const { shell } = startShell();
    const [mountError, bug] = [new Error("a cell could not be drawn"), new Error("a listener's bug")];
    shell.reportError(mountError);
    expect(reportedToEnvironment.mock.calls).toEqual([[mountError]]);

    const onError = vi.fn(() => {
      throw bug;
    });
    shell.on("error", onError);
    shell.reportError(mountError);
    expect(onError).toHaveBeenCalledExactlyOnceWith(mountError);
    expect(reportedToEnvironment.mock.calls).toEqual([[mountError], [bug]]);
  });
});
