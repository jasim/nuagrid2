import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { createChildPath, createEntityRowId, createRootPath } from "@strata/core";
import {
  GridRuntimeProvider,
  NuagridRoot,
  createGridRuntime,
  createInMemoryDataSource,
  pathEdgesOf,
  levelNameOf,
  topics,
  useOwnedGridRuntime,
  useTopic,
  type CursorLocation,
  type LevelPath,
  type ReactGridRuntime,
} from "@strata/core/react";
import { ordersSchema, seedOrders } from "./orders";
import { createSimulatedServer, WELL_BEHAVED, type ServerBehavior } from "./simulated-server";
import { WriteActions } from "./write-actions";

const orders = createInMemoryDataSource(seedOrders);
const ordersPath = createRootPath(ordersSchema.rootLevelName);
const firstOrder = createEntityRowId(ordersPath, seedOrders[0].rowKey);
const linesOfFirstOrder = createChildPath(ordersPath, seedOrders[0].rowKey, "lines");

export function App() {
  // The page makes the runtime itself, so that its own buttons can send it commands.
  // Rows in memory make no network requests, so the page counts the fetches the grid asks for, by level.
  const [fetchCounts, setFetchCounts] = useState<Readonly<Record<string, number>>>({});
  function countFetch(path: LevelPath) {
    const label = labelOf(path);
    setFetchCounts((counts) => ({ ...counts, [label]: (counts[label] ?? 0) + 1 }));
  }
  // The data source outlives the render it is made in, so it reads the choice from a ref.
  const [server, setServer] = useState(WELL_BEHAVED);
  const serverRef = useRef(server);
  serverRef.current = server;
  const runtime = useOwnedGridRuntime(() =>
    createGridRuntime({
      schema: ordersSchema,
      dataSource: createSimulatedServer(orders, () => serverRef.current, countFetch),
    }),
  );
  const setAllExpanded = (areExpanded: boolean) =>
    runtime?.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded });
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
        <button
          type="button"
          onClick={() => runtime?.dispatch({ do: "moveCursor", to: { rowId: firstOrder, colId: "number" } })}
        >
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
      <ServerChoice server={server} onChange={setServer} />
      {runtime ? <FailedSaves runtime={runtime} /> : null}
      <p className="page__hint">
        Fetches sent:{" "}
        {Object.entries(fetchCounts)
          .map(([label, count]) => `${label} ${count}`)
          .join(" · ")}
      </p>
      {runtime ? <CursorLine runtime={runtime} /> : null}
      <div className="page__grid">
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <NuagridRoot />
          </GridRuntimeProvider>
        ) : null}
      </div>
      <p className="page__hint">
        Click a cell, or press Tab to reach the grid, then: arrow keys, Home, End, Page Up and Page Down move the
        cursor; Ctrl or Cmd with Home or End goes to the first or last row; Tab and Shift+Tab go from cell to cell;
        Space or Enter on an Order cell shows or hides its lines. Escape, then Tab, leaves the grid.
      </p>
      <p className="page__hint">
        Press Enter on a cell, double-click it or type on it to edit it; units and totals cannot be edited. In the
        editor, Enter saves and goes down, Tab saves and opens the next cell, Escape changes nothing, and a click
        elsewhere saves. Text the column cannot read, such as <code>abc</code> for a quantity, stays in the editor until
        it is mended or cancelled.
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
    const reply = await runtime.refetchImmediate(linesOfFirstOrder);
    setOutcome(reply.ok ? reply.outcome : `refused, ${reply.refusal.why}`);
  }
  return (
    <div className="page__actions">
      <button type="button" onClick={() => void refetchAndWait()}>
        Refetch now and wait
      </button>
      <button type="button" onClick={() => runtime.refetchWhenShown(linesOfFirstOrder)}>
        Mark out of date
      </button>
      <button type="button" onMouseDown={keepFocus} onClick={() => runtime.refetchWhenShown(ordersPath)}>
        Refetch the orders
      </button>
      <span className="page__hint">
        {labelOf(linesOfFirstOrder)}: {outcome}
      </span>
    </div>
  );
}

/** How the simulated server answers from now on. What was asked of it before is answered as it was then. */
function ServerChoice({ server, onChange }: { server: ServerBehavior; onChange: (server: ServerBehavior) => void }) {
  return (
    <div className="page__actions">
      <label>
        Saves{" "}
        <select
          value={server.saves}
          onChange={(event) => onChange({ ...server, saves: event.target.value as ServerBehavior["saves"] })}
        >
          <option value="made">are made</option>
          <option value="refused">are refused</option>
          <option value="lost">are lost: the connection drops</option>
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={server.hasSlowSaves}
          onChange={(event) => onChange({ ...server, hasSlowSaves: event.target.checked })}
        />{" "}
        A save takes 3 seconds
      </label>
      <label>
        <input
          type="checkbox"
          checked={server.hasSlowFetches}
          onChange={(event) => onChange({ ...server, hasSlowFetches: event.target.checked })}
        />{" "}
        A fetch takes 5 seconds
      </label>
    </div>
  );
}

/** Counts the saves the grid tells of, and lists those that failed with Retry and Cancel edit, also when no level lists their row. */
function FailedSaves({ runtime }: { runtime: ReactGridRuntime }) {
  const failedWrites = useTopic(runtime, topics.failedWrites());
  const [told, setTold] = useState({ saved: 0, failed: 0 });
  useEffect(() => {
    const removeSaved = runtime.on("writeSaved", () => setTold((before) => ({ ...before, saved: before.saved + 1 })));
    const removeFailed = runtime.on("writeFailed", () =>
      setTold((before) => ({ ...before, failed: before.failed + 1 })),
    );
    return () => {
      removeSaved();
      removeFailed();
    };
  }, [runtime]);
  return (
    <GridRuntimeProvider runtime={runtime}>
      <p className="page__hint">
        Cells saved: {told.saved} · Failed: {told.failed} · Not saved now: {failedWrites.length}
      </p>
      {failedWrites.length > 0 ? (
        <ul className="failed-saves">
          {failedWrites.map(({ path, writeId, rowValues, colId, value, failure }) => {
            const { columns } = runtime.schema.levels[levelNameOf(path)];
            const column = columns.find(({ id }) => id === colId);
            const reason = failure.reason instanceof Error ? failure.reason.message : String(failure.reason);
            return (
              <li key={writeId}>
                {String(rowValues[columns[0].id])} · {column?.name}: {String(value)} ·{" "}
                {failure.status === "refused" ? "Not saved" : "Couldn't confirm this was saved"} ({reason}){" "}
                <WriteActions path={path} writeId={writeId} />
              </li>
            );
          })}
        </ul>
      ) : null}
    </GridRuntimeProvider>
  );
}

/** "orders", or "lines of SO-1001". */
function labelOf(path: LevelPath): string {
  const above = pathEdgesOf(path).at(-1);
  return above ? `${levelNameOf(path)} of SO-${above.rowKey}` : levelNameOf(path);
}
