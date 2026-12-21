import { GridRoot, GridRuntimeProvider, createGridRuntime, createInMemoryDataSource, useOwnedGridRuntime } from "@strata/core/react";
import { ordersSchema, seedOrders } from "./orders";

const orders = createInMemoryDataSource(seedOrders);

export function App() {
  // The page makes the runtime itself, so that its own buttons can send it commands.
  const runtime = useOwnedGridRuntime(() => createGridRuntime({ schema: ordersSchema, dataSource: orders }));
  const setAllExpanded = (expanded: boolean) => runtime?.dispatch({ do: "setAllDetailsExpanded", path: null, expanded });
  return (
    <main className="page">
      <p className="page__eyebrow">Nuagrid 2</p>
      <div className="page__actions">
        <button type="button" onClick={() => setAllExpanded(true)}>
          Expand all
        </button>
        <button type="button" onClick={() => setAllExpanded(false)}>
          Collapse all
        </button>
      </div>
      <div className="page__grid">
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <GridRoot />
          </GridRuntimeProvider>
        ) : null}
      </div>
      <p className="page__hint">
        Edit <code>packages/core/src</code> and this page hot-reloads.
      </p>
    </main>
  );
}
