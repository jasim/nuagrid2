import { describe, expect, it, vi } from "vitest";
import { LevelPath, RowId, type RowNode } from "../core/shared";
import { createGridState, transition, type GridStructure } from "../core/transition";
import { topics } from "../selectors";
import { createRuntimeShell, type EffectRunners, type RuntimeShellOptions } from "./runtime-shell";

const structure: GridStructure = {
  rootLevel: "orders",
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
};

/** The shell over the grid's own transition, with two collapsed orders loaded. */
function startShell(options: Partial<RuntimeShellOptions> = {}) {
  const shell = createRuntimeShell({
    initialState: createGridState(structure, false),
    transition,
    effectRunners,
    ...options,
  });
  const show = (rowId: RowId, expanded: boolean) =>
    shell.dispatch({ do: "setDetailsExpanded", rowId, expanded });
  return { shell, show, refetch: () => shell.dispatch({ do: "refetch", path: orders }) };
}

/** The grid's transition, which throws for a refetch that a command asks for. */
const crashingOnRefetch: typeof transition = (state, input) => {
  if (input.kind === "command" && input.command.do === "refetch") throw new Error("boom");
  return transition(state, input);
};

describe("delivering what changed", () => {
  it("wakes only those who watch what changed, and leaves every other snapshot the same object", () => {
    const { shell, show } = startShell();
    const [first, second] = [r1, r2].map((rowId) => topics.row(rowId));
    const [onFirst, onSecond] = [vi.fn(), vi.fn()];
    shell.subscribe(first, onFirst);
    shell.subscribe(second, onSecond);
    const secondBefore = shell.getSnapshot(second);

    expect(show(r1, true)).toEqual({ ok: true });
    expect(onFirst).toHaveBeenCalledTimes(1);
    expect(shell.getSnapshot(first)?.isDetailsExpanded).toBe(true);
    expect(onSecond).not.toHaveBeenCalled();
    expect(shell.getSnapshot(second)).toBe(secondBefore);
  });

  it("waits for the end of a batch, and then wakes once for all that is different from before it", () => {
    const { shell, show } = startShell();
    const [onFirst, onSecond, onLevels] = [vi.fn(), vi.fn(), vi.fn()];
    shell.subscribe(topics.row(r1), onFirst);
    shell.subscribe(topics.row(r2), onSecond);
    shell.subscribe(topics.openLevels(), onLevels);

    shell.batch(() => {
      show(r1, true);
      show(r2, true);
      shell.batch(() => show(r2, false));
      expect(onFirst).not.toHaveBeenCalled();
      expect(shell.read(topics.row(r1))?.isDetailsExpanded).toBe(true);
    });
    expect(onFirst).toHaveBeenCalledTimes(1);
    expect(onSecond).not.toHaveBeenCalled(); // It is collapsed, as it was.
    expect(onLevels).toHaveBeenCalledTimes(1);
  });

  it("lets a listener dispatch, and delivers what that changed next", () => {
    const { shell, show } = startShell();
    const events: string[] = [];
    shell.subscribe(topics.row(r1), () => {
      events.push("first");
      expect(show(r2, true)).toEqual({ ok: true });
      events.push("dispatched");
    });
    shell.subscribe(topics.row(r2), () => events.push("second"));
    show(r1, true);
    expect(events).toEqual(["first", "dispatched", "second"]);
  });

  it("hands each dom notice to the renderer's listener, in order and after the topics, and none to onNotice", () => {
    const events: string[] = [];
    const onNotice = vi.fn();
    const { shell } = startShell({ onNotice });
    shell.subscribe(topics.cell(r2, "customer"), () => events.push("cell"));
    const remove = shell.onDomRequest(({ path, request }) => events.push(`${request.kind} in ${LevelPath.serialize(path)}`));

    shell.batch(() => {
      shell.dispatch({ do: "press", at: { rowId: r1, colId: "customer" } });
      shell.dispatch({ do: "moveCursor", to: { rowId: r2, colId: "customer" }, focus: "keep" });
    });
    const at = `in ${LevelPath.serialize(orders)}`;
    expect(events).toEqual(["cell", `focusCursor ${at}`, `reveal ${at}`]);
    expect(onNotice).not.toHaveBeenCalled();

    remove();
    shell.dispatch({ do: "press", at: { rowId: r1, colId: "customer" } });
    expect(events.slice(3)).toEqual(["cell"]);
  });

  it("makes a view afresh once nobody watches it", () => {
    const { shell, show } = startShell();
    const abandoned = shell.getSnapshot(topics.row(r2)); // As a render that React gives up does.
    show(r1, true);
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
    const { show } = startShell({
      transition: (state, input) => {
        if (input.kind === "command") show(r2, true);
        return transition(state, input);
      },
    });
    expect(() => show(r1, true)).toThrow(/Re-entrant dispatch inside transition/);
  });
});

describe("when `transition` throws", () => {
  it("stops the grid, says so to those who draw it, cancels its work and refuses every command", () => {
    const [onFault, onGrid, stopListening] = [vi.fn(), vi.fn(), vi.fn()];
    const { shell, show, refetch } = startShell({
      transition: crashingOnRefetch,
      onFault,
      effectRunners: { ...effectRunners, outsideChanges: () => stopListening },
    });
    shell.subscribe(topics.grid(), onGrid);

    expect(refetch).toThrow("boom");
    expect(onFault).toHaveBeenCalledTimes(1);
    expect(onGrid).toHaveBeenCalledTimes(1);
    expect(stopListening).toHaveBeenCalledTimes(1);
    expect(shell.read(topics.grid()).life).toBe("faulted");
    expect(shell.getSnapshot(topics.grid()).life).toBe("faulted");
    expect(() => show(r1, true)).toThrow(/faulted/i);
  });

  it("can still be disposed, and then refuses commands instead of throwing", () => {
    const onDispose = vi.fn();
    const { shell, show, refetch } = startShell({ transition: crashingOnRefetch, onDispose });
    expect(refetch).toThrow("boom");
    shell.dispose();
    shell.dispose();
    expect(onDispose).toHaveBeenCalledTimes(1);
    expect(shell.read(topics.grid()).life).toBe("disposed");
    expect(show(r1, true)).toEqual({ ok: false, refusal: { why: "disposed" } });
  });
});

describe("disposing", () => {
  it("happens once, by command or by method, tells those who draw the grid, and then nobody", () => {
    const [onDispose, onGrid, onLate] = [vi.fn(), vi.fn(), vi.fn()];
    const { shell } = startShell({ onDispose });
    shell.subscribe(topics.grid(), onGrid);

    expect(shell.dispatch({ do: "dispose" })).toEqual({ ok: true });
    shell.subscribe(topics.grid(), onLate);
    shell.dispose();
    expect(shell.dispatch({ do: "dispose" })).toMatchObject({ ok: false });
    expect(onDispose).toHaveBeenCalledTimes(1);
    expect(onGrid).toHaveBeenCalledTimes(1);
    expect(onLate).not.toHaveBeenCalled();
    expect(shell.getSnapshot(topics.grid()).life).toBe("disposed");
  });
});
