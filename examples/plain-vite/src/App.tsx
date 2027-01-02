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

/** Seven sample orders split into two pages of five. */
const PAGE_SIZE = 5;

const markSortable = (columns: readonly ColumnSchema[]) => columns.map((column) => ({ ...column, isSortable: true }));

// Both levels support sorting on every data column; the Remove action column is added afterward and is not sortable.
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

/** Wraps `server` to paginate sorted orders; each order's lines still return in full. */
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
  // Count in-memory fetches by level so the status table reflects every fetch the runtime issues.
  const [fetchCounts, setFetchCounts] = useState<Readonly<Record<string, number>>>({});
  function countFetch(path: LevelPath) {
    const label = labelOf(path);
    setFetchCounts((counts) => ({ ...counts, [label]: (counts[label] ?? 0) + 1 }));
  }
  // Keep server behavior in a ref because the data source outlives individual renders.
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
  const fetchEntries = Object.entries(fetchCounts);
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
        // The pager and failed-writes list are separate components so each page chooses where to place them.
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
        <Panel title="Grid status">
          <div className="status-stack">
            <div className="status-group">
              <h3>Cursor</h3>
              {runtime ? <CursorTable runtime={runtime} /> : null}
            </div>
            <div className="status-pair">
              <div className="status-group">
                <h3>Saves</h3>
                {runtime ? <SaveCountsTable runtime={runtime} /> : null}
              </div>
              <div className="status-group">
                <h3>Last paste</h3>
                <table className="data-table data-table--compact">
                  <thead>
                    <tr>
                      <th className="num">Pasted</th>
                      <th className="num">Skipped</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="num">{lastPaste ? lastPaste.cells.length : "—"}</td>
                      <td className="num">{lastPaste ? lastPaste.skipped.length : "—"}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
            <div className="status-group">
              <h3>Fetches sent</h3>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Level</th>
                    <th className="num">Requests</th>
                  </tr>
                </thead>
                <tbody>
                  {fetchEntries.length === 0 ? (
                    <tr>
                      <td>—</td>
                      <td className="num">0</td>
                    </tr>
                  ) : (
                    fetchEntries.map(([label, count]) => (
                      <tr key={label}>
                        <td>{label}</td>
                        <td className="num">{count}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </Panel>
        <Panel title="Runtime commands">
          <dl className="command-rows">
            <dt>Cursor</dt>
            <dd>
              <button
                type="button"
                className="control"
                onClick={() => runtime?.dispatch({ do: "moveCursor", to: { rowId: firstOrderRowId, colId: "number" } })}
              >
                Move to SO-{seedOrders[0].rowKey}
              </button>
              <button
                type="button"
                className="control"
                onMouseDown={keepFocus}
                onClick={() => runtime?.dispatch({ do: "moveCursor", to: null })}
              >
                Clear cursor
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
                Reload orders
              </button>
              <button type="button" className="control" onMouseDown={keepFocus} onClick={() => orders.replaceRows([])}>
                Empty list
              </button>
              <button
                type="button"
                className="control"
                onMouseDown={keepFocus}
                onClick={() => orders.replaceRows(seedOrders)}
              >
                Restore sample orders
              </button>
            </dd>
            <dt>Lines of SO-{seedOrders[0].rowKey}</dt>
            <dd>{runtime ? <ReloadLines runtime={runtime} /> : null}</dd>
          </dl>
        </Panel>
      </div>
      <Guide>
        <GuideTopic title="Move the cursor">
          You can click any cell or press Tab to focus the grid. Inside the grid, the arrow keys, Home, End, Page Up,
          and Page Down move the cursor, while Ctrl or Cmd with Home or End jumps to the first or last row. Tab and
          Shift+Tab move between cells, and pressing Escape followed by Tab moves focus out of the grid.
        </GuideTopic>
        <GuideTopic title="Expand an order's line items">
          Click the expand chevron on an order row, or press Space or Enter on its Order cell, to show or hide its line
          items.
        </GuideTopic>
        <GuideTopic title="Sort and paginate">
          Click a column header to cycle its sort order between ascending, descending, and unsorted. Pressing ArrowDown
          on the last row moves focus to Next below the grid, where pressing Enter loads the next page.
        </GuideTopic>
        <GuideTopic title="Edit cells">
          To edit a cell, press Enter on it, double-click it, or start typing. Pressing Enter saves and moves down,
          pressing Tab saves and opens the next cell, pressing Escape discards the change, and clicking outside saves.
          If you enter a value that the column cannot parse (such as <code>abc</code> in Qty), the editor stays open
          until you fix or cancel it. Units, totals, and the Ship by date of a shipped order are read-only.
        </GuideTopic>
        <GuideTopic title="Select orders and cell ranges">
          Use the row checkboxes to select orders for bulk deletion. To select a range of cells, drag across them or
          hold Shift with the arrow keys. Pressing Delete clears the selected range, and copy and paste work with
          spreadsheets.
        </GuideTopic>
        <GuideTopic title="Add and remove line items">
          Type in the blank row below an order's line items to draft a new line. When you move to another row, the new
          line is saved and the order and line totals update. Clicking Remove deletes a row once the server confirms the
          removal.
        </GuideTopic>
        <GuideTopic title="Test failed saves">
          To simulate save errors, set Saves to Refuse or Drop connection in the toolbar, then edit a cell. The cell
          displays the error, and the failed save is listed below the grid so you can retry or cancel it.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

/** Prevents a toolbar or command button from taking keyboard focus away from the active grid cell. */
const keepFocus = (event: SyntheticEvent) => event.preventDefault();

/** Displays the active cursor's row and column in aligned columns from `cursorChanged` events. */
function CursorTable({ runtime }: { runtime: ReactGridRuntime }) {
  const [cursor, setCursor] = useState<CursorLocation>({ at: "none" });
  useEffect(() => runtime.on("cursorChanged", setCursor), [runtime]);
  const values = cursor.at === "none" ? undefined : runtime.read(topics.rowValues(cursor.rowId));
  const level = cursor.at === "none" ? undefined : runtime.schema.levels[levelNameOf(levelPathOf(cursor.rowId))];
  const row = values && level ? String(values[level.columns[0].id] ?? values.item ?? "Unnamed row") : "—";
  const column =
    values && level
      ? cursor.at === "cell"
        ? (level.columns.find((each) => each.id === cursor.colId)?.name ?? "—")
        : "Whole row"
      : "—";
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>Row</th>
          <th>Column</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>{row}</td>
          <td>{column}</td>
        </tr>
      </tbody>
    </table>
  );
}

/** Deletes the selected orders. Line items are not selectable, so every selected row belongs to the orders level. */
function DeleteSelectedOrders({ runtime }: { runtime: ReactGridRuntime }) {
  const selectedRows = useTopic(runtime, topics.selectedRows());
  const count = selectedRows.length;
  return (
    <button
      type="button"
      className="control control--danger"
      disabled={count === 0}
      onMouseDown={keepFocus}
      onClick={() => void runtime.removeRows(ordersPath, selectedRows.map(rowKeyOf))}
    >
      {count === 0 ? "Delete selected" : `Delete ${count} ${count === 1 ? "order" : "orders"}`}
    </button>
  );
}

/** Triggers immediate or deferred reloads for the first order's line items and reports the awaited outcome. */
function ReloadLines({ runtime }: { runtime: ReactGridRuntime }) {
  const [outcome, setOutcome] = useState("Not run");
  async function refetchAndWait() {
    setOutcome("Loading…");
    const reply = await runtime.refetchImmediate(linesOfFirstOrder);
    setOutcome(reply.ok ? reply.outcome : `Refused: ${reply.refusal.why}`);
  }
  return (
    <>
      <button type="button" className="control" onClick={() => void refetchAndWait()}>
        Reload now
      </button>
      <button type="button" className="control" onClick={() => runtime.refetchWhenShown(linesOfFirstOrder)}>
        Mark stale
      </button>
      <span>{outcome}</span>
    </>
  );
}

/** Displays cumulative saved, failed, and pending-retry write counts in aligned columns. */
function SaveCountsTable({ runtime }: { runtime: ReactGridRuntime }) {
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
    <table className="data-table data-table--compact">
      <thead>
        <tr>
          <th className="num">Saved</th>
          <th className="num">Failed</th>
          <th className="num">Pending retry</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td className="num">{saveCounts.saved}</td>
          <td className="num">{saveCounts.failed}</td>
          <td className="num">{failedWrites.length}</td>
        </tr>
      </tbody>
    </table>
  );
}

/** Formats a level path as "orders" or "lines of SO-1001". */
function labelOf(path: LevelPath): string {
  const above = pathEdgesOf(path).at(-1);
  return above ? `${levelNameOf(path)} of SO-${above.rowKey}` : levelNameOf(path);
}
