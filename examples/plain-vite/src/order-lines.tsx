// Orders with only the first lines of each. The level of the lines has a label, which is its heading, and a link after it, which opens all the lines of that order as a list of their own.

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

/** How many lines the server sends for an order in the list of orders. */
const FIRST_LINE_COUNT = 3;
/** How many it sends at a time when the lines of one order are all there is to see. */
const LINES_PAGE_SIZE = 8;

const ordersPath = createRootPath("orders");
const linesPath = createRootPath("lines");

const addressOfLines = (orderKey: string) => `#/lines/${orderKey}`;

/** Follows the label of the lines. It says so when the order has more lines than are listed, because the last line listed would otherwise look like the last there is. */
function LinesLink({ path }: { readonly path: LevelPath }) {
  const lines = useTopic(useGridRuntime(), topics.level(path));
  // The order that the lines are under.
  const orderKey = pathEdgesOf(path).at(-1)!.rowKey;
  return (
    <a href={addressOfLines(orderKey)}>
      {lines?.page?.isLast === false ? `First ${lines.rowCount} shown · Open all` : "Open"}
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
        text({ id: "customer", name: "Customer", edit: "none", width: { minimum: 220 } }),
        text({ id: "status", name: "Status", edit: "none", width: { minimum: 100, maximum: 120 } }),
        number({ id: "lineCount", name: "Lines", edit: "none", width: { minimum: 76, maximum: 88 } }),
      ],
    },
    lines: linesLevel,
  },
};
/** The same level as a list of its own, where it is the root. A root level has no heading, so the link is not there. */
const linesSchema: GridSchema = { rootLevelName: "lines", levels: { lines: linesLevel } };

/** What the orders on this page are for, in the order they are placed. Two have more lines than are sent, and one has none. */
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

/** `server`, which sends only the first lines of an order. */
function cutLines(server: DataSource): DataSource {
  return {
    ...server,
    async fetch(request, signal) {
      const answer = await server.fetch(request, signal);
      return levelNameOf(request.path) === "lines" ? cutPage(answer.nodes, request.page, FIRST_LINE_COUNT) : answer;
    },
  };
}

/** The lines of one order as the rows of a grid of their own, a page at a time. They are the lines that the list of orders has, so a change made here is there too. */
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
  // The data source outlives the render it is made in, so it reads the choice from a ref.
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
        <GuideTopic title="Open all the lines of an order">
          SO-1001 has 20 lines and lists three, so its link says that there are more. Press the link, or hold Cmd or
          Ctrl as you press it to open the lines in a new tab. Back in the browser returns to the orders.
        </GuideTopic>
        <GuideTopic title="Reach the link from the keyboard">
          The link is not one of the cells. Press Escape on a cell to leave the cells, and then Tab to go to the links.
        </GuideTopic>
        <GuideTopic title="Where else the label is">
          The level is called <code>lines</code> in the schema, and the user always reads “Order lines”. Choose slow
          fetches and open a list to see “Loading Order lines…”. Choose refused saves and change a quantity to see the
          label in the list of failed saves.
        </GuideTopic>
        <GuideTopic title="Levels without a heading">
          SO-1004 has no lines. A level under a row draws nothing when it is empty, so it has no heading and no link.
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
            <a href="#/">All orders</a>
            <h2>
              Lines of {String(order.values.number)}, {String(order.values.customer)}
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
