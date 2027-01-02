// Paginated orders with column sorting, an external search input, an optional per-page total row, and a toggleable pager.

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
/** Eleven weeks of seven orders yield 77 orders (8 pages), leaving space for 3 more on the last page. */
const WEEK_COUNT = 11;
const FIRST_ORDER_NUMBER = 1001;

const columns = ordersSchema.levels.orders.columns.map((column) => ({ ...column, isSortable: true }));
const schema: GridSchema = addRemoveColumn({
  ...ordersSchema,
  levels: {
    ...ordersSchema.levels,
    orders: { ...ordersSchema.levels.orders, columns, options: { canCreateDrafts: true } },
  },
});

/** Repeats the 7 base orders across 11 consecutive weeks. */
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

/** Assigns sequential order numbers to inserted drafts, matching server-generated keys. */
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

/** Cuts a page from the filtered/sorted results and optionally appends a per-page total row. */
function pageOrders(server: DataSource): DataSource {
  return {
    ...server,
    async fetch(request, signal) {
      const matching = await server.fetch(request, signal);
      if (levelNameOf(request.path) !== "orders") return matching;
      const { nodes, page } = cutPage(matching.nodes, request.page, PAGE_SIZE);
      if (request.query.hasPageTotal !== true) return { nodes, page };
      // Use a distinct rowKey per page so changing pages from the total row moves the cursor to the next page's first order.
      const rowKey = `page-total-${page.number}`;
      const totalRow = { rowKey, levelName: "orders", values: { number: "Page total" } };
      return { nodes: appendTotalRow(nodes, columns, totalRow), page };
    },
  };
}

function PagesPage() {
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
              Show pager
            </label>
            <ServerChoice server={server} onChange={setServer} />
          </>
        }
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
          Click a column header to cycle its sort order between ascending, descending, and unsorted. Typing in the
          Search input filters to orders that match every word across any column.
        </GuideTopic>
        <GuideTopic title="Paginate from the keyboard">
          Pressing ArrowDown on the last row moves focus to Next, and pressing Enter there loads the next page and
          places the cursor on its first row. Pressing ArrowUp on Next returns focus to the grid, and pressing ArrowUp
          on the first row moves focus to Previous in the same way.
        </GuideTopic>
        <GuideTopic title="Hide the pager">
          If you uncheck Show pager, pressing ArrowDown on the last row does nothing even when another page exists,
          because no pager is mounted to handle the navigation request.
        </GuideTopic>
        <GuideTopic title="Add an order">
          The blank draft row for a new order appears only on the last page because new rows are appended at the end of
          the dataset. Click Last in the pager to jump there.
        </GuideTopic>
        <GuideTopic title="Toggle the page total">
          Unchecking Show page total removes the summary row so the last order is the final row on each page.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

/** Reads and updates the filter and page-total flag directly on the orders level query. */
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
        Show page total
      </label>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PagesPage />
  </StrictMode>,
);
