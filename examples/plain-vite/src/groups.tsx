// Orders grouped by one or two columns with collapsible group headers, a grand total row, and nested line items.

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

/** Grouping presets ordered from outermost to innermost column. */
const GROUPINGS = {
  Status: ["status"],
  Channel: ["channel"],
  "Channel, then status": ["channel", "status"],
  None: [],
} satisfies Record<string, readonly string[]>;
type Grouping = keyof typeof GROUPINGS;

/** Custom query payload forwarded with every orders fetch. */
type OrdersQuery = { readonly grouping: Grouping };

/** Wraps `server` to group orders according to `request.query.grouping` and append a grand total row. */
function groupOrders(server: DataSource): DataSource {
  return {
    ...server,
    async fetch(request, signal) {
      const answer = await server.fetch(request, signal);
      if (levelNameOf(request.path) !== "orders") return answer;
      const { grouping } = request.query as OrdersQuery;
      const groupingColumns = GROUPINGS[grouping].map((colId) => columns.find(({ id }) => id === colId)!);
      const grouped = layOutByGroups(answer.nodes, groupingColumns, columns);
      return { nodes: appendTotalRow(grouped, columns, grandTotal) };
    },
  };
}

function GroupsPage() {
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
        <GuideTopic title="Expand and collapse groups">
          Click a group header's chevron, or press Enter or Space on any cell in that header, to expand or collapse its
          orders. Each order row also has its own chevron to show or hide its line items.
        </GuideTopic>
        <GuideTopic title="Move an order between groups">
          If you change an order's Status and press Tab to keep editing, the order moves to its new group after the save
          completes. Focus stays in the cell you are editing, even if the destination group is collapsed.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

/** Reads and updates the grouping directly in the orders level query so the page stores no separate copy. */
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
