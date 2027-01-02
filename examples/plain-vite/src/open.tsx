// Read-oriented orders list where rows activate orders and customer cells activate customer links.

import { StrictMode, useEffect } from "react";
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
import { ExamplePage, Guide, GuideTopic, Panel, Workbench } from "./example-page";
import { seedOrders } from "./orders";
import { usePageHash } from "./page-hash";

/** Orders with customer link targets; two counter sales have no customer record to open. */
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
      childLevels: ["lines"],
      options: { activatesRowsOn: ["enter", "press"] },
      columns: [
        addExpansionControl(identifier({ id: "number", name: "Order", width: { minimum: 130, maximum: 130 } })),
        text({
          id: "customer",
          name: "Customer",
          edit: "none",
          width: { minimum: 190, maximum: 260 },
          activation: {
            canActivate: (row) => customerAddressOf(row) !== null,
            run: ({ row }) => window.location.assign(customerAddressOf(row)!),
          },
          renderCell: ({ row, defaultContent }) => {
            const address = customerAddressOf(row);
            if (address === null) return defaultContent;
            // Keep the grid as one tab stop and leave keyboard focus on the cell when clicking the link.
            return (
              <a href={address} tabIndex={-1} onMouseDown={(event) => event.preventDefault()}>
                {defaultContent}
              </a>
            );
          },
        }),
        text({ id: "status", name: "Status", edit: "none", width: { minimum: 90, maximum: 100 } }),
        currency({ id: "total", name: "Total", edit: "none", width: { minimum: 100, maximum: 120 } }),
        text({ id: "note", name: "Note", edit: "default", width: { minimum: 160, maximum: 260 } }),
      ],
    },
    // Line items have no detail route, so this level does not enable `activatesRowsOn`.
    lines: {
      name: "lines",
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
    <ExamplePage file="open.html">
      <Workbench gridClassName="workbench__grid--orders-open">
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <NuagridRoot />
          </GridRuntimeProvider>
        ) : null}
      </Workbench>
      <div className="panels">
        <OpenedPanel />
      </div>
      <Guide>
        <GuideTopic title="Activate with Enter">
          Pressing Enter on a Customer cell opens that customer. Counter sales have no customer link, so pressing Enter
          on them opens the order instead, just as it does on Status and Total. On the Order cell, Enter and Space
          expand or collapse the order's line items, and on the Note cell, Enter opens the editor.
        </GuideTopic>
        <GuideTopic title="Activate by clicking">
          Clicking a customer link opens that customer, clicking the expand chevron shows or hides the order's line
          items, and clicking anywhere else in an order row opens the order. Child line rows do not activate.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

/** Shows the order or customer selected by the URL hash, simulating navigation to a detail page. */
function OpenedPanel() {
  const address = usePageHash();
  const order = orders.find(({ rowKey }) => address === orderAddressOf(rowKey));
  const orderOfCustomer = orders.find(({ values }) => address === values.customerAddress);
  const kind = order ? "Order" : orderOfCustomer ? "Customer" : "—";
  const target = order
    ? String(order.values.number)
    : orderOfCustomer
      ? String(orderOfCustomer.values.customer)
      : "None yet";
  return (
    <Panel title="Last opened">
      <table className="data-table data-table--compact" aria-live="polite">
        <thead>
          <tr>
            <th>Kind</th>
            <th>Target</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>{kind}</td>
            <td>{target}</td>
          </tr>
        </tbody>
      </table>
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OpenPage />
  </StrictMode>,
);
