// The orders in pages: sorted by their headers, searched from a field of the page's own, and turned by the grid's pager. Each page ends in its total.

import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createRootPath, levelNameOf } from "@nuagrid2/core";
import "@nuagrid2/core/index.css";
import {
  appendTotalRow,
  createGridRuntime,
  createInMemoryDataSource,
  cutPage,
  deviceTimeZone,
  FailedWritesList,
  GridRuntimeProvider,
  LevelPager,
  NuagridRoot,
  setDisplayTimeZone,
  topics,
  useOwnedGridRuntime,
  useTopic,
  type DataSource,
  type GridSchema,
  type InMemoryDataSource,
  type ReactGridRuntime,
  type RowNode,
} from "@nuagrid2/core/react";
import { ExamplePage, Guide, GuideTopic, Workbench } from "./example-page";
import { keepTotals } from "./order-totals";
import { ordersSchema, seedOrders } from "./orders";
import { addRemoveColumn } from "./remove-column";
import { ServerChoice } from "./server-choice";
import { createSimulatedServer, WELL_BEHAVED } from "./simulated-server";

setDisplayTimeZone(deviceTimeZone());

const ordersPath = createRootPath("orders");
const PAGE_SIZE = 10;
/** With seven orders a week this makes eight pages, and the last has room for three more orders. */
const WEEK_COUNT = 11;
const FIRST_ORDER_NUMBER = 1001;

// The data source below can sort by every column of the orders, so each header sorts.
const columns = ordersSchema.levels.orders.columns.map((column) => ({ ...column, isSortable: true }));
const schema: GridSchema = addRemoveColumn({
  ...ordersSchema,
  levels: {
    ...ordersSchema.levels,
    orders: { ...ordersSchema.levels.orders, columns, options: { canCreateDrafts: true } },
  },
});

/** The seven orders of the other pages, placed again each week. */
const weeklyOrders: readonly RowNode[] = Array.from({ length: WEEK_COUNT }, (_, week) =>
  seedOrders.map((order, index) => {
    const orderNumber = FIRST_ORDER_NUMBER + week * seedOrders.length + index;
    const shipBy = addDays(String(order.values.shipBy), week * 7);
    return { ...order, rowKey: `${orderNumber}`, values: { ...order.values, number: `SO-${orderNumber}`, shipBy } };
  }),
).flat();

function addDays(isoDate: string, dayCount: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dayCount);
  return date.toISOString().slice(0, 10);
}

/** `orders`, which gives each new order the next number, as a server would. */
function numberNewOrders(orders: InMemoryDataSource): InMemoryDataSource {
  let nextOrderNumber = FIRST_ORDER_NUMBER + weeklyOrders.length;
  return {
    ...orders,
    commit(path, operations) {
      if (levelNameOf(path) !== "orders") return orders.commit(path, operations);
      return orders.commit(
        path,
        operations.map((operation) => {
          if (operation.kind !== "insert") return operation;
          const values = { ...operation.values, number: `SO-${nextOrderNumber++}`, units: 0, total: 0 };
          return { ...operation, values };
        }),
      );
    },
  };
}

const orders = numberNewOrders(keepTotals(createInMemoryDataSource(weeklyOrders, { columns: { orders: columns } })));

/** `server`, whose orders come one page at a time. The server has sorted and searched them, so a page is cut from the orders that match. The total is added last, so it counts the orders of its page. */
function pageOrders(server: DataSource): DataSource {
  return {
    ...server,
    async fetch(request, signal) {
      const matching = await server.fetch(request, signal);
      if (levelNameOf(request.path) !== "orders") return matching;
      const { nodes, page } = cutPage(matching.nodes, request.page, PAGE_SIZE);
      // A field of this page's own, which the grid sends with every fetch and does not read.
      if (request.query.hasPageTotal !== true) return { nodes, page };
      // The key is the page's own. The cursor stays on a row whose key is in the new answer, so with one key for every
      // page, a page turn from the total would lead to the next total and not to the first order.
      const rowKey = `page-total-${page.number}`;
      const totalRow = { rowKey, levelName: "orders", values: { number: "Page total" } };
      return { nodes: appendTotalRow(nodes, columns, totalRow), page };
    },
  };
}

function PagesPage() {
  // The data source outlives the render it is made in, so it reads the choice from a ref.
  const [server, setServer] = useState(WELL_BEHAVED);
  const serverRef = useRef(server);
  serverRef.current = server;
  const [hasPager, setHasPager] = useState(true);
  const runtime = useOwnedGridRuntime(() =>
    createGridRuntime({
      schema,
      dataSource: pageOrders(
        createSimulatedServer(
          orders,
          () => serverRef.current,
          () => {},
        ),
      ),
      initialQueries: { orders: { hasPageTotal: true } },
    }),
  );
  return (
    <ExamplePage file="pages.html">
      <Workbench
        gridClassName="workbench__grid--full-page-height"
        toolbar={
          <>
            {runtime ? <QueryControls runtime={runtime} /> : null}
            <label className="field">
              <input type="checkbox" checked={hasPager} onChange={(event) => setHasPager(event.target.checked)} />
              Pager
            </label>
            <ServerChoice server={server} onChange={setServer} />
          </>
        }
        // The grid draws neither of these: a page puts them where it wants them.
        footer={
          runtime ? (
            <>
              {hasPager ? <LevelPager runtime={runtime} path={ordersPath} /> : null}
              <FailedWritesList runtime={runtime} />
            </>
          ) : null
        }
      >
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <NuagridRoot />
          </GridRuntimeProvider>
        ) : null}
      </Workbench>
      <Guide>
        <GuideTopic title="Sort and search">
          Press a header to sort by it: ascending, then descending, then not at all. The search finds the orders that
          have each of its words in some column.
        </GuideTopic>
        <GuideTopic title="Turn pages from the keyboard">
          Down on the last row goes to Next, and Enter there turns the page and goes to its first row. Up on Next goes
          back to the rows. Up on the first row goes to Previous in the same way.
        </GuideTopic>
        <GuideTopic title="Leave out the pager">
          Without the pager, Down on the last row does nothing while there is a next page, because nothing on the page
          hears the grid's request.
        </GuideTopic>
        <GuideTopic title="Add an order">
          The blank row for a new order is on the last page only, because it stands at the end of the list. Press Last
          to go there.
        </GuideTopic>
        <GuideTopic title="Page total">
          The page total counts the orders of its page. Without it, the last order is the last row of the page.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

/** The page's own controls. They show and set fields of the orders' query, so the page keeps no copy of it, and each keeps what the headers and the other control have set. */
function QueryControls({ runtime }: { runtime: ReactGridRuntime }) {
  const query = useTopic(runtime, topics.level(ordersPath))?.query;
  const search = (text: string) =>
    void runtime.setQuery(ordersPath, { ...query, filter: text === "" ? undefined : { conditions: [], search: text } });
  return (
    <>
      <label className="field">
        Search
        <input
          type="search"
          className="control"
          value={query?.filter?.search ?? ""}
          onChange={(event) => search(event.target.value)}
        />
      </label>
      <label className="field">
        <input
          type="checkbox"
          checked={query?.hasPageTotal === true}
          onChange={(event) => void runtime.setQuery(ordersPath, { ...query, hasPageTotal: event.target.checked })}
        />
        Page total
      </label>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PagesPage />
  </StrictMode>,
);
