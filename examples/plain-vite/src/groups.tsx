// The orders under headings: laid out by the values of one column or two, chosen on the page, with each order's lines as a level under it.

import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createRootPath, levelNameOf } from "@strata/core";
import "@strata/core/index.css";
import {
  appendTotalRow,
  createGridRuntime,
  createInMemoryDataSource,
  deviceTimeZone,
  FailedWritesList,
  GridRuntimeProvider,
  layOutByGroups,
  NuagridRoot,
  setDisplayTimeZone,
  useOwnedGridRuntime,
  type DataSource,
} from "@strata/core/react";
import { keepTotals } from "./order-totals";
import { ordersSchema, seedOrders } from "./orders";
import { addRemoveColumn } from "./remove-column";
import { ServerChoice } from "./server-choice";
import { createSimulatedServer, WELL_BEHAVED } from "./simulated-server";
import "./example.css";

setDisplayTimeZone(deviceTimeZone());

const schema = addRemoveColumn(ordersSchema);
const ordersPath = createRootPath(schema.rootLevelName);
const { columns } = schema.levels[schema.rootLevelName];
const orders = keepTotals(createInMemoryDataSource(seedOrders));
const grandTotal = { rowKey: "total", levelName: "orders", values: { number: "All orders" } };

/** The columns the orders can be grouped by, the outermost first, by what the page calls them. */
const GROUPINGS = {
  Status: ["status"],
  Channel: ["channel"],
  "Channel, then status": ["channel", "status"],
  Nothing: [],
} satisfies Record<string, readonly string[]>;
type Grouping = keyof typeof GROUPINGS;

/** `server`, whose orders come in the groups that `readGrouping` says when they are asked for, with a grand total below them. It reports every save, so an order whose status changes goes to its new group. */
function groupOrders(server: DataSource, readGrouping: () => Grouping): DataSource {
  return {
    ...server,
    async fetch(request, signal) {
      const groupingColumns = GROUPINGS[readGrouping()].map((colId) => columns.find(({ id }) => id === colId)!);
      const answer = await server.fetch(request, signal);
      if (levelNameOf(request.path) !== "orders") return answer;
      const grouped = layOutByGroups(answer.nodes, groupingColumns, columns);
      return { nodes: appendTotalRow(grouped, columns, grandTotal) };
    },
  };
}

function GroupsPage() {
  // The data source outlives the render it is made in, so it reads both choices from refs.
  const [server, setServer] = useState(WELL_BEHAVED);
  const serverRef = useRef(server);
  serverRef.current = server;
  const [grouping, setGrouping] = useState<Grouping>("Status");
  const groupingRef = useRef(grouping);
  const runtime = useOwnedGridRuntime(() =>
    createGridRuntime({
      schema,
      dataSource: groupOrders(
        createSimulatedServer(
          orders,
          () => serverRef.current,
          () => {},
        ),
        () => groupingRef.current,
      ),
      areDetailsExpandedByDefault: false,
    }),
  );
  function groupBy(next: Grouping) {
    setGrouping(next);
    groupingRef.current = next;
    runtime?.refetchWhenShown(ordersPath);
  }
  const setAllExpanded = (areExpanded: boolean) =>
    runtime?.dispatch({ do: "setAllRowsExpanded", path: ordersPath, areExpanded });
  return (
    <main className="page">
      <p className="page__eyebrow">Nuagrid 2 · Orders in groups</p>
      <p className="page__hint">
        <a href="/">Orders and their lines</a> · <a href="/accounts.html">A chart of accounts</a>
      </p>
      <div className="page__actions">
        <label>
          Group by{" "}
          <select value={grouping} onChange={(event) => groupBy(event.target.value as Grouping)}>
            {Object.keys(GROUPINGS).map((each) => (
              <option key={each}>{each}</option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => setAllExpanded(true)}>
          Expand all groups
        </button>
        <button type="button" onClick={() => setAllExpanded(false)}>
          Collapse all groups
        </button>
      </div>
      <ServerChoice server={server} onChange={setServer} />
      {runtime ? (
        <>
          <div className="page__grid page__grid--arrow-first">
            <GridRuntimeProvider runtime={runtime}>
              <NuagridRoot />
            </GridRuntimeProvider>
          </div>
          <FailedWritesList runtime={runtime} />
        </>
      ) : null}
      <p className="page__hint">
        Click the arrow of a heading, or press Enter or Space on any of its cells, to hide or show its orders. The arrow
        of an order shows its lines.
      </p>
      <p className="page__hint">
        Type a status, press Tab and type on: the order goes to its new group once it is saved, and the cell you type in
        goes with it, also into a group that is collapsed.
      </p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <GroupsPage />
  </StrictMode>,
);
