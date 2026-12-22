import { useEffect, useState, type SyntheticEvent } from "react";
import { childPath, createEntityRowId, rootPath } from "@strata/core";
import {
  GridRuntimeProvider,
  NuagridRoot,
  createGridRuntime,
  createInMemoryDataSource,
  pathEdges,
  pathLevelName,
  topics,
  useOwnedGridRuntime,
  type CursorLocation,
  type KeyPress,
  type LevelPath,
  type ReactGridRuntime,
} from "@strata/core/react";
import { ordersSchema, seedOrders } from "./orders";

const orders = createInMemoryDataSource(seedOrders);
const ordersPath = rootPath(ordersSchema.rootLevel);
const firstOrder = createEntityRowId(ordersPath, seedOrders[0].rowKey);
const linesOfFirstOrder = childPath(ordersPath, seedOrders[0].rowKey, "lines");

export function App() {
  // The page makes the runtime itself, so that its own buttons can send it commands.
  // Rows in memory make no network requests, so the page counts the fetches the grid asks for, by level.
  const [fetchCounts, setFetchCounts] = useState<Readonly<Record<string, number>>>({});
  const runtime = useOwnedGridRuntime(() =>
    createGridRuntime({
      schema: ordersSchema,
      dataSource: {
        ...orders,
        fetch(request, signal) {
          const label = labelOf(request.path);
          setFetchCounts((counts) => ({ ...counts, [label]: (counts[label] ?? 0) + 1 }));
          return orders.fetch(request, signal);
        },
      },
    }),
  );
  // The page takes the key "o", which the grid has no use for, and leaves every other to the grid.
  const [taken, setTaken] = useState<{ readonly times: number; readonly last: KeyPress } | null>(null);
  function takeKey(keyPress: KeyPress) {
    if (keyPress.key !== "o" || keyPress.ctrl || keyPress.meta || keyPress.alt) return;
    setTaken((before) => ({ times: (before?.times ?? 0) + 1, last: keyPress }));
    return "handled" as const;
  }
  const setAllExpanded = (expanded: boolean) => runtime?.dispatch({ do: "setAllDetailsExpanded", path: null, expanded });
  return (
    <main className="page">
      <p className="page__eyebrow">Nuagrid 2</p>
      <div className="page__actions">
        <button type="button" onClick={() => setAllExpanded(true)}>
          Expand all
        </button>
        <button type="button" onClick={() => setAllExpanded(false)}>
          Collapse all
        </button>
        <button type="button" onClick={() => runtime?.dispatch({ do: "moveCursor", to: { rowId: firstOrder, colId: "number" } })}>
          Cursor to first order
        </button>
        <button type="button" onMouseDown={keepFocus} onClick={() => orders.replaceRows([])}>
          Empty the orders
        </button>
        <button type="button" onMouseDown={keepFocus} onClick={() => orders.replaceRows(seedOrders)}>
          Bring the orders back
        </button>
        <button type="button" onMouseDown={keepFocus} onClick={() => runtime?.dispatch({ do: "moveCursor", to: null })}>
          Clear the cursor
        </button>
      </div>
      {runtime ? <ReloadLines runtime={runtime} /> : null}
      <p className="page__hint">
        Fetches sent:{" "}
        {Object.entries(fetchCounts)
          .map(([label, count]) => `${label} ${count}`)
          .join(" · ")}
      </p>
      {runtime ? <CursorLine runtime={runtime} /> : null}
      <p className="page__hint">
        interceptKey took: {taken ? `${taken.last.key}, pressed on the ${taken.last.pressedOn}, ${taken.times} in all` : "nothing yet (press o in the grid)"}
      </p>
      <div className="page__grid">
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <NuagridRoot interceptKey={takeKey} />
          </GridRuntimeProvider>
        ) : null}
      </div>
      <p className="page__hint">
        Click a cell, or press Tab to reach the grid, then: arrow keys, Home, End, Page Up and Page Down move the cursor; Ctrl
        or Cmd with Home or End goes to the first or last row; Tab and Shift+Tab go from cell to cell; Space or Enter on an
        Order cell shows or hides its lines. Escape, then Tab, leaves the grid.
      </p>
      <p className="page__hint">
        Edit <code>packages/core/src</code> and this page hot-reloads.
      </p>
    </main>
  );
}

/** For a button that acts on the grid while a cell keeps keyboard focus: the browser focuses what the mouse goes down on, unless that is prevented. */
const keepFocus = (event: SyntheticEvent) => event.preventDefault();

/** Where the cursor is, as the `cursorChanged` event says: the row by its first column's value, and the column by its name. */
function CursorLine({ runtime }: { runtime: ReactGridRuntime }) {
  const [cursor, setCursor] = useState<CursorLocation>({ at: "none" });
  useEffect(() => runtime.on("cursorChanged", setCursor), [runtime]);
  const node = cursor.at === "none" ? undefined : runtime.read(topics.row(cursor.rowId))?.node;
  const level = node && runtime.schema.levels[node.levelName];
  if (!node || !level) return <p className="page__hint">Cursor: none</p>;
  const row = String(node.values[level.columns[0].id]);
  const column = cursor.at === "cell" ? level.columns.find((each) => each.id === cursor.colId)?.name : "whole row";
  return (
    <p className="page__hint">
      Cursor: {row} · {column}
    </p>
  );
}

/** Reloads the lines of the first order in both ways, and shows how the one that can be awaited ended. */
function ReloadLines({ runtime }: { runtime: ReactGridRuntime }) {
  const [outcome, setOutcome] = useState("not asked yet");
  async function refetchAndWait() {
    setOutcome("waiting");
    const ended = await runtime.refetchImmediate(linesOfFirstOrder);
    setOutcome(typeof ended === "string" ? ended : `refused, ${ended.why}`);
  }
  return (
    <div className="page__actions">
      <button type="button" onClick={() => void refetchAndWait()}>
        Refetch now and wait
      </button>
      <button type="button" onClick={() => runtime.refetchWhenShown(linesOfFirstOrder)}>
        Mark out of date
      </button>
      <span className="page__hint">
        {labelOf(linesOfFirstOrder)}: {outcome}
      </span>
    </div>
  );
}

/** "orders", or "lines of SO-1001". */
function labelOf(path: LevelPath): string {
  const above = pathEdges(path).at(-1);
  return above ? `${pathLevelName(path)} of SO-${above.rowKey}` : pathLevelName(path);
}
