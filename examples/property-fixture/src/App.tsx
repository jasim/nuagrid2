import { useState, type SyntheticEvent } from "react";
import {
  FailedWritesList,
  GridRuntimeProvider,
  NuagridRoot,
  createGridRuntime,
  createRootPath,
  useOwnedGridRuntime,
  type DataSource,
  type GridSchema,
} from "@nuagrid2/core/react";
// The plain example's columns, so that the two pages draw the same grid.
import { ordersSchema } from "../../plain-vite/src/orders";
import { FetchRefused } from "./orders-store";

type OrdersGridProps = {
  readonly dataSource: DataSource;
  readonly isInScrollBox: boolean;
  /** Whether each order's lines end in a blank row, into which a new one is typed. The page then has the list of failed saves too. */
  readonly canAddLines: boolean;
};

/** The Bombadil page: the plain example's grid and buttons, a button after the grid for Tab to leave to, and one that unmounts the grid and mounts another. */
export function App(props: OrdersGridProps) {
  const [isGridMounted, setIsGridMounted] = useState(true);
  return (
    <main className="fixture">
      {isGridMounted ? <OrdersGrid {...props} /> : null}
      <button type="button" data-testid="after-grid">
        After the grid
      </button>
      <button
        type="button"
        data-testid="mount-toggle"
        aria-pressed={isGridMounted}
        onClick={() => setIsGridMounted(!isGridMounted)}
      >
        Grid
      </button>
    </main>
  );
}

function OrdersGrid({ dataSource, isInScrollBox, canAddLines }: OrdersGridProps) {
  const runtime = useOwnedGridRuntime(() => createPageRuntime(dataSource, canAddLines));
  const setAllExpanded = (areExpanded: boolean) =>
    runtime?.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded });
  return (
    <>
      <div>
        <button type="button" data-testid="expand-all" onClick={() => setAllExpanded(true)}>
          Expand all
        </button>
        <button type="button" data-testid="collapse-all" onClick={() => setAllExpanded(false)}>
          Collapse all
        </button>
        <button
          type="button"
          data-testid="refetch-orders"
          onMouseDown={keepFocus}
          onClick={() => runtime?.refetchWhenShown(createRootPath(ordersSchema.rootLevelName))}
        >
          Refetch orders
        </button>
      </div>
      {runtime ? (
        <GridRuntimeProvider runtime={runtime}>
          {isInScrollBox ? (
            <div className="fixture__scroll-box" data-testid="scroll-box">
              <NuagridRoot />
            </div>
          ) : (
            <NuagridRoot />
          )}
        </GridRuntimeProvider>
      ) : null}
      {runtime && canAddLines ? <FailedWritesList runtime={runtime} /> : null}
    </>
  );
}

/** A grid's runtime. A fetch that a spec made fail is expected; any other error goes on to the browser, where Bombadil's own rules find it. */
function createPageRuntime(dataSource: DataSource, canAddLines: boolean) {
  const { orders, lines } = ordersSchema.levels;
  const schema: GridSchema = {
    ...ordersSchema,
    levels: { orders, lines: { ...lines, options: { canCreateDrafts: canAddLines } } },
  };
  const runtime = createGridRuntime({ schema, dataSource });
  runtime.on("error", (error) => {
    if (!(error instanceof FetchRefused)) reportError(error);
  });
  return runtime;
}

/** For a button that acts on the grid while a cell or Retry keeps keyboard focus. */
const keepFocus = (event: SyntheticEvent) => event.preventDefault();
