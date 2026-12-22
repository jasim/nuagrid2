import {
  GridRuntimeProvider,
  NuagridRoot,
  createGridRuntime,
  createInMemoryDataSource,
  useOwnedGridRuntime,
} from "@strata/core/react";
// The plain example's orders and lines, so that the two pages draw the same grid.
import { ordersSchema, seedOrders } from "../../plain-vite/src/orders";

const orders = createInMemoryDataSource(seedOrders);

/** The Bombadil page: the plain example's grid and buttons, and a button after the grid for Tab to leave to. */
export function App() {
  const runtime = useOwnedGridRuntime(() => createGridRuntime({ schema: ordersSchema, dataSource: orders }));
  const setAllExpanded = (expanded: boolean) => runtime?.dispatch({ do: "setAllDetailsExpanded", path: null, expanded });
  return (
    <main className="fixture">
      <div>
        <button type="button" data-testid="expand-all" onClick={() => setAllExpanded(true)}>
          Expand all
        </button>
        <button type="button" data-testid="collapse-all" onClick={() => setAllExpanded(false)}>
          Collapse all
        </button>
      </div>
      {runtime ? (
        <GridRuntimeProvider runtime={runtime}>
          <NuagridRoot />
        </GridRuntimeProvider>
      ) : null}
      <button type="button" data-testid="after-grid">
        After the grid
      </button>
    </main>
  );
}
