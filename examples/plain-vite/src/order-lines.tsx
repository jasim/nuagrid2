// Orders with only the first 3 line items shown inline. The child level defines `label` and `renderLabelLink`
// so users can open the full paginated list of line items for an order.

import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createChildPath, createRootPath, levelNameOf } from "@nuagrid2/core";
import "@nuagrid2/core/index.css";
import {
  addExpansionControl,
  createGridRuntime,
  createInMemoryDataSource,
  currency,
  cutPage,
  FailedWritesList,
  GridRuntimeProvider,
  identifier,
  LevelPager,
  NuagridRoot,
  number,
  pathEdgesOf,
  text,
  topics,
  useGridRuntime,
  useOwnedGridRuntime,
  useTopic,
  type DataSource,
  type GridSchema,
  type LevelPath,
  type LevelSchema,
  type ReactGridRuntime,
  type RowNode,
} from "@nuagrid2/core/react";
import { ExamplePage, Guide, GuideTopic, Workbench } from "./example-page";
import { seedOrders } from "./orders";
import { usePageHash } from "./page-hash";
import { ServerChoice } from "./server-choice";
import { createSimulatedServer, WELL_BEHAVED, type ServerBehavior } from "./simulated-server";

/** Number of line items returned inline under each order. */
const FIRST_LINE_COUNT = 3;
/** Number of line items returned per page when viewing a single order's full line list. */
const LINES_PAGE_SIZE = 8;

const ordersPath = createRootPath("orders");
const linesPath = createRootPath("lines");

const addressOfLines = (orderKey: string) => `#/lines/${orderKey}`;

/** Link rendered beside the nested level heading; notes truncation when more lines exist on the server. */
function LinesLink({ path }: { readonly path: LevelPath }) {
  const lines = useTopic(useGridRuntime(), topics.level(path));
  const orderKey = pathEdgesOf(path).at(-1)!.rowKey;
  return (
    <a href={addressOfLines(orderKey)}>
      {lines?.page?.isLast === false ? `Open all lines (first ${lines.rowCount} shown)` : "Open lines"}
    </a>
  );
}

const linesLevel: LevelSchema = {
  name: "lines",
  label: "Order lines",
  renderLabelLink: ({ path }) => <LinesLink path={path} />,
  childLevels: [],
  options: {},
  columns: [
    text({ id: "sku", name: "SKU", edit: "none", width: { minimum: 124, maximum: 136 } }),
    text({ id: "item", name: "Line item", edit: "default", width: { minimum: 260, maximum: 320 } }),
    number({ id: "qty", name: "Qty", edit: "default", width: { minimum: 76, maximum: 88 } }),
    currency({ id: "price", name: "Unit price", edit: "default", width: { minimum: 108, maximum: 128 } }),
  ],
};

const ordersSchema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      childLevels: ["lines"],
      options: {},
      columns: [
        addExpansionControl(identifier({ id: "number", name: "Order", width: { minimum: 130, maximum: 130 } })),
        text({ id: "customer", name: "Customer", edit: "none", width: { minimum: 220, maximum: 380 } }),
        text({ id: "status", name: "Status", edit: "none", width: { minimum: 100, maximum: 120 } }),
        number({ id: "lineCount", name: "Lines", edit: "none", width: { minimum: 76, maximum: 88 } }),
      ],
    },
    lines: linesLevel,
  },
};
/** Standalone view for one order's lines. A root level renders no heading, so the heading link is omitted here. */
const linesSchema: GridSchema = { rootLevelName: "lines", levels: { lines: linesLevel } };

/** Line counts per order: two exceed the 3-line preview limit, and one has 0 lines. */
const LINE_COUNTS = [20, 3, 9, 0, 2];
const products = seedOrders.flatMap(({ childLevels }) => childLevels!.lines as readonly RowNode[]);

const orders = createInMemoryDataSource(
  LINE_COUNTS.map((lineCount, orderIndex) => {
    const { rowKey, values } = seedOrders[orderIndex];
    const lines = Array.from({ length: lineCount }, (_, index) => ({
      ...products[(orderIndex + index) % products.length],
      rowKey: `${index + 1}`,
    }));
    const { number, customer, status } = values;
    return { rowKey, levelName: "orders", values: { number, customer, status, lineCount }, childLevels: { lines } };
  }),
);

/** Wraps `server` so nested line fetches return only the first `FIRST_LINE_COUNT` rows. */
function cutLines(server: DataSource): DataSource {
  return {
    ...server,
    async fetch(request, signal) {
      const answer = await server.fetch(request, signal);
      return levelNameOf(request.path) === "lines" ? cutPage(answer.nodes, request.page, FIRST_LINE_COUNT) : answer;
    },
  };
}

/** Exposes one order's lines as a paginated root level backed by the same in-memory store, so edits stay in sync. */
function createLinesSource(server: DataSource, orderKey: string): DataSource {
  const pathUnderOrder = createChildPath(ordersPath, orderKey, "lines");
  return {
    async fetch(request, signal) {
      const { nodes } = await server.fetch({ ...request, path: pathUnderOrder }, signal);
      return cutPage(nodes, request.page, LINES_PAGE_SIZE);
    },
    commit: (_path, operations) => server.commit!(pathUnderOrder, operations),
  };
}

function OrderLinesPage() {
  const [behavior, setBehavior] = useState(WELL_BEHAVED);
  const behaviorRef = useRef(behavior);
  behaviorRef.current = behavior;
  const [server] = useState(() =>
    createSimulatedServer(
      orders,
      () => behaviorRef.current,
      () => {},
    ),
  );
  const hash = usePageHash();
  const openedOrder = seedOrders.find(({ rowKey }) => hash === addressOfLines(rowKey));
  const list = { server, behavior, onBehaviorChange: setBehavior };
  return (
    <ExamplePage file="order-lines.html">
      {openedOrder ? <LinesOfOrder key={openedOrder.rowKey} order={openedOrder} {...list} /> : <Orders {...list} />}
      <Guide>
        <GuideTopic title="Open the full list of lines">
          SO-1001 has 20 lines and displays only the first 3 inline, so its heading link indicates that more lines
          exist. Click the link to open all 20 lines in a paginated view, or Cmd-click / Ctrl-click it to open them in a
          new tab. Use the browser's Back button or the Back to orders link to return.
        </GuideTopic>
        <GuideTopic title="Reach the heading link from the keyboard">
          Heading links sit outside the cell grid so arrow navigation stays within cells. Press Escape on a cell to
          leave the grid, then press Tab to reach the heading links.
        </GuideTopic>
        <GuideTopic title="Where the level label appears">
          The child level is keyed as <code>lines</code> in the schema, and its <code>label</code> is set to “Order
          lines” so users never see the internal key. If you enable Delay fetches and expand an order, the loading
          status displays “Loading Order lines…”. If you set Saves to Refuse and edit a quantity, the failed writes list
          below the grid also labels the level “Order lines”.
        </GuideTopic>
        <GuideTopic title="Empty child levels">
          SO-1004 has 0 lines. An empty nested level is not rendered under its parent row, so it has no heading and no
          link.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

type ListProps = {
  readonly server: DataSource;
  readonly behavior: ServerBehavior;
  readonly onBehaviorChange: (behavior: ServerBehavior) => void;
};

function Orders({ server, behavior, onBehaviorChange }: ListProps) {
  const runtime = useOwnedGridRuntime(() =>
    createGridRuntime({ schema: ordersSchema, dataSource: cutLines(server), areDetailsExpandedByDefault: true }),
  );
  const setAllExpanded = (areExpanded: boolean) =>
    runtime?.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded });
  return (
    <Workbench
      toolbar={
        <>
          <button type="button" className="control" onClick={() => setAllExpanded(true)}>
            Expand all
          </button>
          <button type="button" className="control" onClick={() => setAllExpanded(false)}>
            Collapse all
          </button>
          <ServerChoice server={behavior} onChange={onBehaviorChange} />
        </>
      }
      footer={runtime ? <FailedWritesList runtime={runtime} /> : null}
    >
      <GridOf runtime={runtime} />
    </Workbench>
  );
}

function LinesOfOrder({ order, server, behavior, onBehaviorChange }: ListProps & { readonly order: RowNode }) {
  const runtime = useOwnedGridRuntime(() =>
    createGridRuntime({ schema: linesSchema, dataSource: createLinesSource(server, order.rowKey) }),
  );
  return (
    <Workbench
      toolbar={
        <>
          <div className="lines-heading">
            <a href="#/">← Back to orders</a>
            <h2>
              Lines of {String(order.values.number)} ({String(order.values.customer)})
            </h2>
          </div>
          <ServerChoice server={behavior} onChange={onBehaviorChange} />
        </>
      }
      footer={
        runtime ? (
          <>
            <LevelPager runtime={runtime} path={linesPath} />
            <FailedWritesList runtime={runtime} />
          </>
        ) : null
      }
    >
      <GridOf runtime={runtime} />
    </Workbench>
  );
}

function GridOf({ runtime }: { readonly runtime: ReactGridRuntime | null }) {
  return runtime ? (
    <GridRuntimeProvider runtime={runtime}>
      <NuagridRoot />
    </GridRuntimeProvider>
  ) : null;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderLinesPage />
  </StrictMode>,
);
