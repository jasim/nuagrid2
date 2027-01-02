// The same orders four times, to compare what the user selects them with: the highlight alone, checkboxes, a control of the page's own, and a list of whole rows.

import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "@nuagrid2/core/index.css";
import {
  createGridRuntime,
  createInMemoryDataSource,
  currency,
  GridRuntimeProvider,
  identifier,
  NuagridRoot,
  rowCheckboxes,
  text,
  topics,
  useOwnedGridRuntime,
  useTopic,
  type GridRuntimeOptions,
  type GridSchema,
  type ReactGridRuntime,
  type RowNode,
  type RowSelector,
} from "@nuagrid2/core/react";
import { ExamplePage, Workbench } from "./example-page";
import { seedOrders } from "./orders";

const orders: readonly RowNode[] = seedOrders.map(({ rowKey, levelName, values }) => ({ rowKey, levelName, values }));

/** The grid takes the press, so the radio button only shows which order is picked. */
const rowRadios: RowSelector = {
  renderInRow: ({ row, isSelected }) => (
    <input
      type="radio"
      aria-label={`Pick ${String(row.values.number)}`}
      checked={isSelected}
      readOnly
      tabIndex={-1}
      style={{ margin: 0 }}
    />
  ),
};

const schemaOf = (rowSelector?: RowSelector): GridSchema => ({
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowSelector,
      childLevels: [],
      options: {},
      columns: [
        identifier({ id: "number", name: "Order", width: { minimum: 100, maximum: 110 } }),
        text({ id: "customer", name: "Customer", edit: "default", width: { minimum: 190 } }),
        text({ id: "status", name: "Status", edit: "none", width: { minimum: 90, maximum: 100 } }),
        currency({ id: "total", name: "Total", edit: "none", width: { minimum: 100, maximum: 120 } }),
      ],
    },
  },
});

function OrdersToSelect({
  title,
  children,
  rowSelector,
  ...interaction
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly rowSelector?: RowSelector;
} & Pick<GridRuntimeOptions, "interactionMode" | "rowSelection">) {
  const runtime = useOwnedGridRuntime(() =>
    createGridRuntime({
      schema: schemaOf(rowSelector),
      dataSource: createInMemoryDataSource(orders),
      ...interaction,
    }),
  );
  return (
    <section className="selection" aria-label={title}>
      <h2>{title}</h2>
      <p>{children}</p>
      <Workbench footer={runtime ? <SelectedCount runtime={runtime} /> : null}>
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <NuagridRoot />
          </GridRuntimeProvider>
        ) : null}
      </Workbench>
    </section>
  );
}

function SelectedCount({ runtime }: { readonly runtime: ReactGridRuntime }) {
  return <p>Selected: {useTopic(runtime, topics.selectedRowCount(null))}</p>;
}

function SelectionPage() {
  return (
    <ExamplePage file="selection.html">
      <div className="selections">
        <OrdersToSelect title="The highlight alone">
          Cmd+press or Ctrl+press on a row selects it beside the others, and with Shift the rows up to it. Shift+Space
          selects the cursor's row. The cells are edited as ever.
        </OrdersToSelect>
        <OrdersToSelect title="Checkboxes" rowSelector={rowCheckboxes}>
          The same, and a checkbox on each row and in the header.
        </OrdersToSelect>
        <OrdersToSelect title="A control of the page's own" rowSelector={rowRadios} rowSelection="single">
          A radio button that this page draws, in a grid in which one row can be selected at once.
        </OrdersToSelect>
        <OrdersToSelect title="A list of whole rows" interactionMode="row">
          A press or an arrow selects the row. Shift selects a run, and Cmd or Ctrl adds one row.
        </OrdersToSelect>
      </div>
    </ExamplePage>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SelectionPage />
  </StrictMode>,
);
