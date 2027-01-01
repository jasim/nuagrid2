import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { createChildPath, createEntityRowId, createRootPath, levelPathOf, rowKeyOf } from "@nuagrid2/core";
import {
  FailedWritesList,
  GridRuntimeProvider,
  LevelPager,
  NuagridRoot,
  createGridRuntime,
  createInMemoryDataSource,
  cutPage,
  pathEdgesOf,
  levelNameOf,
  topics,
  useOwnedGridRuntime,
  useTopic,
  type ColumnSchema,
  type CursorLocation,
  type DataSource,
  type LevelPath,
  type PlacedPaste,
  type ReactGridRuntime,
} from "@nuagrid2/core/react";
import { keepTotals } from "./order-totals";
import { ordersSchema, seedOrders } from "./orders";
import { addRemoveColumn } from "./remove-column";
import { ServerChoice } from "./server-choice";
import { createSimulatedServer, WELL_BEHAVED } from "./simulated-server";

/** The seven orders make two pages. */
const PAGE_SIZE = 5;

const markSortable = (columns: readonly ColumnSchema[]) => columns.map((column) => ({ ...column, isSortable: true }));

// The data source below can sort by every column of both levels, so each header sorts. The Remove column is added after them and does not sort.
const orderColumns = markSortable(ordersSchema.levels.orders.columns);
const lineColumns = markSortable(ordersSchema.levels.lines.columns);
const schema = addRemoveColumn({
  ...ordersSchema,
  levels: {
    orders: { ...ordersSchema.levels.orders, columns: orderColumns },
    lines: { ...ordersSchema.levels.lines, columns: lineColumns },
  },
});
const orders = keepTotals(
  createInMemoryDataSource(seedOrders, { columns: { orders: orderColumns, lines: lineColumns } }),
);
const ordersPath = createRootPath(schema.rootLevelName);
const firstOrderRowId = createEntityRowId(ordersPath, seedOrders[0].rowKey);
const linesOfFirstOrder = createChildPath(ordersPath, seedOrders[0].rowKey, "lines");

/** `server`, whose orders come one page at a time. The server has sorted them, so a page is cut from the sorted orders. The lines of an order come whole. */
function pageOrders(server: DataSource): DataSource {
  return {
    ...server,
    async fetch(request, signal) {
      const answer = await server.fetch(request, signal);
      return levelNameOf(request.path) === "orders" ? cutPage(answer.nodes, request.page, PAGE_SIZE) : answer;
    },
  };
}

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
      schema,
      dataSource: pageOrders(createSimulatedServer(orders, () => serverRef.current, countFetch)),
    }),
  );
  const [lastPaste, setLastPaste] = useState<PlacedPaste | null>(null);
  const setAllExpanded = (areExpanded: boolean) =>
    runtime?.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded });
  return (
    <main className="page">
      <p className="page__eyebrow">Nuagrid 2</p>
      <p className="page__hint">
        <a href="/groups.html">The orders in groups</a> · <a href="/pages.html">Orders in pages</a> ·{" "}
        <a href="/accounts.html">A chart of accounts</a> · <a href="/selection.html">Ways to select rows</a>
      </p>
      <div className="page__actions">
        <button type="button" onClick={() => setAllExpanded(true)}>
          Expand all
        </button>
        <button type="button" onClick={() => setAllExpanded(false)}>
          Collapse all
        </button>
        <button
          type="button"
          onClick={() => runtime?.dispatch({ do: "moveCursor", to: { rowId: firstOrderRowId, colId: "number" } })}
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
      {runtime ? <DeleteSelectedOrders runtime={runtime} /> : null}
      {runtime ? <ReloadLines runtime={runtime} /> : null}
      <ServerChoice server={server} onChange={setServer} />
      {runtime ? <SaveCounts runtime={runtime} /> : null}
      <p className="page__hint">
        Fetches sent:{" "}
        {Object.entries(fetchCounts)
          .map(([label, count]) => `${label} ${count}`)
          .join(" · ")}
      </p>
      {runtime ? <CursorLine runtime={runtime} /> : null}
      <p className="page__hint">
        Last paste: {lastPaste ? `${lastPaste.cells.length} pasted, ${lastPaste.skipped.length} skipped` : "none"}
      </p>
      <div className="page__grid">
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <NuagridRoot onPasted={setLastPaste} />
          </GridRuntimeProvider>
        ) : null}
      </div>
      {/* The grid draws neither of these: a page puts them where it wants them. */}
      {runtime ? <LevelPager runtime={runtime} path={ordersPath} /> : null}
      {runtime ? <FailedWritesList runtime={runtime} /> : null}
      <p className="page__hint">
        Click a cell, or press Tab to reach the grid, then: arrow keys, Home, End, Page Up and Page Down move the
        cursor; Ctrl or Cmd with Home or End goes to the first or last row; Tab and Shift+Tab go from cell to cell;
        Space or Enter on an Order cell shows or hides its lines. Escape, then Tab, leaves the grid.
      </p>
      <p className="page__hint">
        Press a header to sort by it: ascending, then descending, then not at all. The orders come five to a page. Down
        on the last row goes to Next below the grid, and Enter there turns the page.
      </p>
      <p className="page__hint">
        Press Enter on a cell, double-click it or type on it to edit it; units, totals and the ship date of a shipped
        order cannot be edited. In the editor, Enter saves and goes down, Tab saves and opens the next cell, Escape
        changes nothing, and a click elsewhere saves. Text the column cannot read, such as <code>abc</code> for a
        quantity, stays in the editor until it is mended or cancelled.
      </p>
      <p className="page__hint">
        Tick orders to delete them together. Drag over cells, or hold Shift with an arrow key, to highlight a range of
        them: Delete empties it, and copy and paste work with a spreadsheet.
      </p>
      <p className="page__hint">
        Type in the blank row between an order's lines and their total to add one; it is saved when you go to another
        row, and the totals then count it. Remove takes a row away once the server has. With saves that are refused or
        lost, the row is marked with the reason, and it and every other failed save is in a list below the grid, to be
        tried again or cancelled.
      </p>
      <p className="page__hint">
        Edit <code>packages/core/src</code> and this page hot-reloads.
      </p>
    </main>
  );
}

/** For a button that acts on the grid while a cell keeps keyboard focus: the browser focuses what the mouse goes down on, unless that is prevented. */
const keepFocus = (event: SyntheticEvent) => event.preventDefault();

/** Where the cursor is, as the `cursorChanged` event says: the row by its first column's value, or by its line item, where a total has its label, and the column by its name. */
function CursorLine({ runtime }: { runtime: ReactGridRuntime }) {
  const [cursor, setCursor] = useState<CursorLocation>({ at: "none" });
  useEffect(() => runtime.on("cursorChanged", setCursor), [runtime]);
  const values = cursor.at === "none" ? undefined : runtime.read(topics.rowValues(cursor.rowId));
  const level = cursor.at === "none" ? undefined : runtime.schema.levels[levelNameOf(levelPathOf(cursor.rowId))];
  if (!values || !level) return <p className="page__hint">Cursor: none</p>;
  const row = String(values[level.columns[0].id] ?? values.item ?? "a row with no name yet");
  const column = cursor.at === "cell" ? level.columns.find((each) => each.id === cursor.colId)?.name : "whole row";
  return (
    <p className="page__hint">
      Cursor: {row} · {column}
    </p>
  );
}

/** Removes the selected orders. The lines cannot be selected, so every selected row is an order. */
function DeleteSelectedOrders({ runtime }: { runtime: ReactGridRuntime }) {
  const selectedRows = useTopic(runtime, topics.selectedRows());
  return (
    <div className="page__actions">
      <button
        type="button"
        disabled={selectedRows.length === 0}
        onMouseDown={keepFocus}
        onClick={() => void runtime.removeRows(ordersPath, selectedRows.map(rowKeyOf))}
      >
        Delete {selectedRows.length} {selectedRows.length === 1 ? "row" : "rows"}
      </button>
    </div>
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

/** Counts the saves the grid tells of, cells, new rows and removes alike, and those that wait for the user. */
function SaveCounts({ runtime }: { runtime: ReactGridRuntime }) {
  const failedWrites = useTopic(runtime, topics.failedWrites());
  const [saveCounts, setSaveCounts] = useState({ saved: 0, failed: 0 });
  useEffect(() => {
    const removeSaved = runtime.on("writeSaved", () =>
      setSaveCounts((before) => ({ ...before, saved: before.saved + 1 })),
    );
    const removeFailed = runtime.on("writeFailed", () =>
      setSaveCounts((before) => ({ ...before, failed: before.failed + 1 })),
    );
    return () => {
      removeSaved();
      removeFailed();
    };
  }, [runtime]);
  return (
    <p className="page__hint">
      Saved: {saveCounts.saved} · Failed: {saveCounts.failed} · Not saved now: {failedWrites.length}
    </p>
  );
}

/** "orders", or "lines of SO-1001". */
function labelOf(path: LevelPath): string {
  const above = pathEdgesOf(path).at(-1);
  return above ? `${levelNameOf(path)} of SO-${above.rowKey}` : levelNameOf(path);
}
