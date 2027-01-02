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
import { ExamplePage, Guide, GuideTopic, Panel, Workbench } from "./example-page";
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
    <ExamplePage file="index.html">
      <Workbench
        toolbar={
          <>
            <button type="button" className="control" onClick={() => setAllExpanded(true)}>
              Expand all
            </button>
            <button type="button" className="control" onClick={() => setAllExpanded(false)}>
              Collapse all
            </button>
            {runtime ? <DeleteSelectedOrders runtime={runtime} /> : null}
            <ServerChoice server={server} onChange={setServer} />
          </>
        }
        // The grid draws neither of these: a page puts them where it wants them.
        footer={
          runtime ? (
            <>
              <LevelPager runtime={runtime} path={ordersPath} />
              <FailedWritesList runtime={runtime} />
            </>
          ) : null
        }
      >
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <NuagridRoot onPasted={setLastPaste} />
          </GridRuntimeProvider>
        ) : null}
      </Workbench>
      <div className="panels">
        <Panel title="What the grid tells the page">
          <dl className="figures">
            <dt>Cursor</dt>
            <dd>{runtime ? <CursorPlace runtime={runtime} /> : null}</dd>
            <dt>Saves</dt>
            <dd>{runtime ? <SaveCounts runtime={runtime} /> : null}</dd>
            <dt>Fetches sent</dt>
            <dd>
              {Object.entries(fetchCounts)
                .map(([label, count]) => `${label} ${count}`)
                .join(" · ")}
            </dd>
            <dt>Last paste</dt>
            <dd>{lastPaste ? `${lastPaste.cells.length} pasted, ${lastPaste.skipped.length} skipped` : "none"}</dd>
          </dl>
        </Panel>
        <Panel title="What the page tells the grid">
          <dl className="figures">
            <dt>Cursor</dt>
            <dd>
              <button
                type="button"
                className="control"
                onClick={() => runtime?.dispatch({ do: "moveCursor", to: { rowId: firstOrderRowId, colId: "number" } })}
              >
                Go to the first order
              </button>
              <button
                type="button"
                className="control"
                onMouseDown={keepFocus}
                onClick={() => runtime?.dispatch({ do: "moveCursor", to: null })}
              >
                Clear
              </button>
            </dd>
            <dt>Orders</dt>
            <dd>
              <button
                type="button"
                className="control"
                onMouseDown={keepFocus}
                onClick={() => runtime?.refetchWhenShown(ordersPath)}
              >
                Refetch
              </button>
              <button type="button" className="control" onMouseDown={keepFocus} onClick={() => orders.replaceRows([])}>
                Empty
              </button>
              <button
                type="button"
                className="control"
                onMouseDown={keepFocus}
                onClick={() => orders.replaceRows(seedOrders)}
              >
                Bring back
              </button>
            </dd>
            <dt>Lines of SO-{seedOrders[0].rowKey}</dt>
            <dd>{runtime ? <ReloadLines runtime={runtime} /> : null}</dd>
          </dl>
        </Panel>
      </div>
      <Guide>
        <GuideTopic title="Move the cursor">
          Click a cell, or press Tab to reach the grid. The arrow keys, Home, End, Page Up and Page Down move the
          cursor. Ctrl or Cmd with Home or End goes to the first or last row, and Tab and Shift+Tab go from cell to
          cell. Escape, then Tab, leaves the grid.
        </GuideTopic>
        <GuideTopic title="Show the lines of an order">
          Press the arrow of an order, or Space or Enter on its Order cell, to show or hide its lines.
        </GuideTopic>
        <GuideTopic title="Sort and turn pages">
          Press a header to sort by it: ascending, then descending, then not at all. Down on the last row goes to Next
          below the grid, and Enter there turns the page.
        </GuideTopic>
        <GuideTopic title="Edit a cell">
          Press Enter on a cell, double-click it or type on it. Enter saves and goes down, Tab saves and opens the next
          cell, Escape changes nothing, and a click elsewhere saves. Text the column cannot read, such as{" "}
          <code>abc</code> for a quantity, stays in the editor until it is mended or cancelled. Units, totals and the
          ship date of a shipped order cannot be edited.
        </GuideTopic>
        <GuideTopic title="Select orders and cells">
          Tick orders to delete them together. Drag over cells, or hold Shift with an arrow key, to highlight a range of
          them: Delete empties it, and copy and paste work with a spreadsheet.
        </GuideTopic>
        <GuideTopic title="Add and remove lines">
          Type in the blank row between an order's lines and their total to add one. It is saved when you go to another
          row, and the totals then count it. Remove takes a row away once the server has.
        </GuideTopic>
        <GuideTopic title="Saves that fail">
          Choose saves that are refused, or that are lost because the connection drops, and change a cell. The cell is
          marked with the reason, and every failed save is in a list below the grid, to be tried again or cancelled.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

/** For a button that acts on the grid while a cell keeps keyboard focus: the browser focuses what the mouse goes down on, unless that is prevented. */
const keepFocus = (event: SyntheticEvent) => event.preventDefault();

/** Where the cursor is, as the `cursorChanged` event says: the row by its first column's value, or by its line item, where a total has its label, and the column by its name. */
function CursorPlace({ runtime }: { runtime: ReactGridRuntime }) {
  const [cursor, setCursor] = useState<CursorLocation>({ at: "none" });
  useEffect(() => runtime.on("cursorChanged", setCursor), [runtime]);
  const values = cursor.at === "none" ? undefined : runtime.read(topics.rowValues(cursor.rowId));
  const level = cursor.at === "none" ? undefined : runtime.schema.levels[levelNameOf(levelPathOf(cursor.rowId))];
  if (!values || !level) return "none";
  const row = String(values[level.columns[0].id] ?? values.item ?? "a row with no name yet");
  const column = cursor.at === "cell" ? level.columns.find((each) => each.id === cursor.colId)?.name : "whole row";
  return `${row} · ${column}`;
}

/** Removes the selected orders. The lines cannot be selected, so every selected row is an order. */
function DeleteSelectedOrders({ runtime }: { runtime: ReactGridRuntime }) {
  const selectedRows = useTopic(runtime, topics.selectedRows());
  return (
    <button
      type="button"
      className="control control--danger"
      disabled={selectedRows.length === 0}
      onMouseDown={keepFocus}
      onClick={() => void runtime.removeRows(ordersPath, selectedRows.map(rowKeyOf))}
    >
      Delete {selectedRows.length} {selectedRows.length === 1 ? "order" : "orders"}
    </button>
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
    <>
      <button type="button" className="control" onClick={() => void refetchAndWait()}>
        Refetch and wait
      </button>
      <button type="button" className="control" onClick={() => runtime.refetchWhenShown(linesOfFirstOrder)}>
        Mark out of date
      </button>
      <span>{outcome}</span>
    </>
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
    <>
      {saveCounts.saved} saved · {saveCounts.failed} failed · {failedWrites.length} not saved now
    </>
  );
}

/** "orders", or "lines of SO-1001". */
function labelOf(path: LevelPath): string {
  const above = pathEdgesOf(path).at(-1);
  return above ? `${levelNameOf(path)} of SO-${above.rowKey}` : levelNameOf(path);
}
