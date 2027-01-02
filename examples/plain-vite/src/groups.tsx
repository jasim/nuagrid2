// The orders under headings: laid out by the values of one column or two, chosen on the page, with each order's lines as a level under it.

import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createRootPath, levelNameOf } from "@nuagrid2/core";
import "@nuagrid2/core/index.css";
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
  topics,
  useOwnedGridRuntime,
  useTopic,
  type DataSource,
  type ReactGridRuntime,
} from "@nuagrid2/core/react";
import { ExamplePage, Guide, GuideTopic, Workbench } from "./example-page";
import { keepTotals } from "./order-totals";
import { ordersSchema, seedOrders } from "./orders";
import { addRemoveColumn } from "./remove-column";
import { ServerChoice } from "./server-choice";
import { createSimulatedServer, WELL_BEHAVED } from "./simulated-server";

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

/** What the orders are asked for. The grid sends `grouping`, a field of this page's own, with every fetch, and does not read it. */
type OrdersQuery = { readonly grouping: Grouping };

/** `server`, whose orders come in the groups that their query names, with a grand total below them. It reports every save, so an order whose status changes goes to its new group. */
function groupOrders(server: DataSource): DataSource {
  return {
    ...server,
    async fetch(request, signal) {
      const answer = await server.fetch(request, signal);
      if (levelNameOf(request.path) !== "orders") return answer;
      // The type of a query knows no field of the app's own. Only this page sets the query of the orders.
      const { grouping } = request.query as OrdersQuery;
      const groupingColumns = GROUPINGS[grouping].map((colId) => columns.find(({ id }) => id === colId)!);
      const grouped = layOutByGroups(answer.nodes, groupingColumns, columns);
      return { nodes: appendTotalRow(grouped, columns, grandTotal) };
    },
  };
}

function GroupsPage() {
  // The data source outlives the render it is made in, so it reads the choice from a ref.
  const [server, setServer] = useState(WELL_BEHAVED);
  const serverRef = useRef(server);
  serverRef.current = server;
  const runtime = useOwnedGridRuntime(() =>
    createGridRuntime({
      schema,
      dataSource: groupOrders(
        createSimulatedServer(
          orders,
          () => serverRef.current,
          () => {},
        ),
      ),
      initialQueries: { orders: { grouping: "Status" } satisfies OrdersQuery },
      areDetailsExpandedByDefault: false,
    }),
  );
  const setAllExpanded = (areExpanded: boolean) =>
    runtime?.dispatch({ do: "setAllRowsExpanded", path: ordersPath, areExpanded });
  return (
    <ExamplePage file="groups.html">
      <Workbench
        gridClassName="workbench__grid--arrow-first"
        toolbar={
          <>
            {runtime ? <GroupingChoice runtime={runtime} /> : null}
            <button type="button" className="control" onClick={() => setAllExpanded(true)}>
              Expand all groups
            </button>
            <button type="button" className="control" onClick={() => setAllExpanded(false)}>
              Collapse all groups
            </button>
            <ServerChoice server={server} onChange={setServer} />
          </>
        }
        footer={runtime ? <FailedWritesList runtime={runtime} /> : null}
      >
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <NuagridRoot />
          </GridRuntimeProvider>
        ) : null}
      </Workbench>
      <Guide>
        <GuideTopic title="Show and hide a group">
          Click the arrow of a heading, or press Enter or Space on any of its cells, to hide or show its orders. The
          arrow of an order shows its lines.
        </GuideTopic>
        <GuideTopic title="Move an order to another group">
          Type a status, press Tab and type on: the order goes to its new group once it is saved, and the cell you type
          in goes with it, also into a group that is collapsed.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

/** Shows and sets the grouping in the query of the orders, so the page keeps no copy of it. */
function GroupingChoice({ runtime }: { runtime: ReactGridRuntime }) {
  const query = useTopic(runtime, topics.level(ordersPath))?.query as OrdersQuery | undefined;
  return (
    <label className="field">
      Group by
      <select
        className="control"
        value={query?.grouping}
        onChange={(event) => void runtime.setQuery(ordersPath, { ...query, grouping: event.target.value })}
      >
        {Object.keys(GROUPINGS).map((each) => (
          <option key={each}>{each}</option>
        ))}
      </select>
    </label>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <GroupsPage />
  </StrictMode>,
);
