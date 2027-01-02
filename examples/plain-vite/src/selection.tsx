// Four row selection configurations on the same orders dataset: highlight only, checkboxes,
// a custom single-select radio column, and row interaction mode.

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

/** Renders a read-only radio input whose selection state is controlled by the grid. */
const rowRadios: RowSelector = {
  renderInRow: ({ row, isSelected }) => (
    <input
      type="radio"
      aria-label={`Select ${String(row.values.number)}`}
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
        text({ id: "customer", name: "Customer", edit: "default", width: { minimum: 170, maximum: 220 } }),
        text({ id: "status", name: "Status", edit: "none", width: { minimum: 90, maximum: 100 } }),
        currency({ id: "total", name: "Total", edit: "none", width: { minimum: 100, maximum: 116 } }),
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
  return (
    <table className="data-table data-table--compact">
      <tbody>
        <tr>
          <th>Selected rows</th>
          <td className="num">{useTopic(runtime, topics.selectedRowCount(null))}</td>
        </tr>
      </tbody>
    </table>
  );
}

function SelectionPage() {
  return (
    <ExamplePage file="selection.html">
      <div className="selections">
        <OrdersToSelect title="Highlight only">
          Cmd-click or Ctrl-click adds a row to the selection, Shift-click selects a range, and Shift+Space selects the
          cursor row. Cells remain editable as usual.
        </OrdersToSelect>
        <OrdersToSelect title="Row checkboxes" rowSelector={rowCheckboxes}>
          Uses the same keyboard and modifier shortcuts, plus a checkbox on every row and a select-all checkbox in the
          header.
        </OrdersToSelect>
        <OrdersToSelect title="Custom selector (radio buttons)" rowSelector={rowRadios} rowSelection="single">
          Renders a custom radio button in each row while limiting selection to one row at a time.
        </OrdersToSelect>
        <OrdersToSelect title="Row interaction mode" interactionMode="row">
          Clicking a row or moving with the arrow keys selects that whole row. Shift selects a range, and Cmd or Ctrl
          toggles individual rows.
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
