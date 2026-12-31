// A list of orders to read. The user opens a customer from its link and an order from its row, with the keyboard or the mouse, and the panel beside the list shows what was opened.

import { StrictMode, useEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { rowKeyOf } from "@nuagrid2/core";
import "@nuagrid2/core/index.css";
import {
  addExpansionControl,
  createGridRuntime,
  createInMemoryDataSource,
  currency,
  GridRuntimeProvider,
  identifier,
  NuagridRoot,
  text,
  useOwnedGridRuntime,
  type GridSchema,
  type LevelRow,
  type RowNode,
} from "@nuagrid2/core/react";
import { seedOrders } from "./orders";
import "./example.css";

/** The orders, each with the address of its customer. Two were sold over the counter and have no customer to open. */
const orders: readonly RowNode[] = seedOrders.map(({ values, ...order }) => {
  if (order.rowKey === "1003" || order.rowKey === "1005")
    return { ...order, values: { ...values, customer: "Counter sale", customerAddress: null } };
  return { ...order, values: { ...values, customerAddress: `#/customers/of-${order.rowKey}` } };
});

const orderAddressOf = (rowKey: string) => `#/orders/${rowKey}`;
const customerAddressOf = (row: LevelRow) => row.values.customerAddress as string | null;

const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: { activatesRowsOn: ["enter", "press"] },
      columns: [
        addExpansionControl(identifier({ id: "number", name: "Order", width: { minimum: 130, maximum: 130 } })),
        text({
          id: "customer",
          name: "Customer",
          edit: "none",
          width: { minimum: 190 },
          activation: {
            canActivate: (row) => customerAddressOf(row) !== null,
            run: ({ row }) => window.location.assign(customerAddressOf(row)!),
          },
          renderCell: ({ row, defaultContent }) => {
            const address = customerAddressOf(row);
            if (address === null) return defaultContent;
            // The grid stays one tab stop, and a press on the link leaves focus on the cell.
            return (
              <a href={address} tabIndex={-1} onMouseDown={(event) => event.preventDefault()}>
                {defaultContent}
              </a>
            );
          },
        }),
        text({ id: "status", name: "Status", edit: "none", width: { minimum: 90, maximum: 100 } }),
        currency({ id: "total", name: "Total", edit: "none", width: { minimum: 100, maximum: 120 } }),
        text({ id: "note", name: "Note", edit: "default", width: { minimum: 160 } }),
      ],
    },
    // The lines have no page of their own, so this level does not say `activatesRowsOn`.
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "item", name: "Line item", edit: "none", width: { minimum: 236, maximum: 308 } }),
        currency({ id: "lineTotal", name: "Line total", edit: "none", width: { minimum: 100, maximum: 116 } }),
      ],
    },
  },
};

function OpenPage() {
  const runtime = useOwnedGridRuntime(() =>
    createGridRuntime({ schema, dataSource: createInMemoryDataSource(orders) }),
  );
  useEffect(
    () => runtime?.on("rowActivated", ({ row }) => window.location.assign(orderAddressOf(rowKeyOf(row.id)))),
    [runtime],
  );
  return (
    <main className="page">
      <p className="page__eyebrow">Nuagrid 2 · Opening orders and customers</p>
      <p className="page__hint">
        <a href="/">Orders and their lines</a>
      </p>
      <div className="page__list-and-panel">
        <div className="page__grid page__grid--orders-open">
          {runtime ? (
            <GridRuntimeProvider runtime={runtime}>
              <NuagridRoot />
            </GridRuntimeProvider>
          ) : null}
        </div>
        <OpenedPanel />
      </div>
      <p className="page__hint">
        Enter on a customer opens the customer. A counter sale has none, so Enter there opens the order, as it does on
        Status and Total. On Order, Enter and Space show or hide the lines, and on Note, Enter edits. A press opens the
        customer on its link, shows or hides the lines on the arrow, and opens the order anywhere else in its row. The
        lines do not open.
      </p>
    </main>
  );
}

/** Shows the order or the customer that the page's address names. In an app this is a page of its own. */
function OpenedPanel() {
  const address = useSyncExternalStore(subscribeToAddress, () => window.location.hash);
  const order = orders.find(({ rowKey }) => address === orderAddressOf(rowKey));
  const orderOfCustomer = orders.find(({ values }) => address === values.customerAddress);
  return (
    <p aria-live="polite">
      Opened:{" "}
      {order
        ? `order ${order.values.number}`
        : orderOfCustomer
          ? `customer ${orderOfCustomer.values.customer}`
          : "nothing yet"}
    </p>
  );
}

function subscribeToAddress(listener: () => void): () => void {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OpenPage />
  </StrictMode>,
);
