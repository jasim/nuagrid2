import { createEntityRowId, rootPath } from "@strata/core";
import {
  GridRoot,
  GridRuntimeProvider,
  createGridRuntime,
  createInMemoryDataSource,
  topics,
  useOwnedGridRuntime,
  useTopic,
  type ReactGridRuntime,
} from "@strata/core/react";
import { ordersSchema, seedOrders } from "./orders";

const orders = createInMemoryDataSource(seedOrders);
const firstOrder = createEntityRowId(rootPath(ordersSchema.rootLevel), seedOrders[0].rowKey);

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
        <button type="button" onClick={() => runtime?.dispatch({ do: "moveCursor", to: { rowId: firstOrder, colId: "number" } })}>
          Cursor to first order
        </button>
      </div>
      {runtime ? <CursorLine runtime={runtime} /> : null}
      <div className="page__grid">
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <GridRoot />
          </GridRuntimeProvider>
        ) : null}
      </div>
      <p className="page__hint">
        Click a cell, or press Tab to reach the grid, then: arrow keys, Home, End, Page Up and Page Down move the cursor; Ctrl
        or Cmd with Home or End goes to the first or last row; Tab and Shift+Tab go from cell to cell; Space or Enter on an
        Order cell shows or hides its lines. Escape, then Tab, leaves the grid.
      </p>
      <p className="page__hint">
        Edit <code>packages/core/src</code> and this page hot-reloads.
      </p>
    </main>
  );
}

/** Where the cursor is, read from the `cursor` topic: the row by its first column's value, and the column by its name. */
function CursorLine({ runtime }: { runtime: ReactGridRuntime }) {
  const cursor = useTopic(runtime, topics.cursor());
  const node = cursor.at === "none" ? undefined : runtime.read(topics.row(cursor.rowId))?.node;
  const level = node && runtime.schema.levels[node.levelName];
  if (!node || !level) return <p className="page__hint">Cursor: none</p>;
  const row = String(node.values[level.columns[0].id]);
  const column = cursor.at === "cell" ? level.columns.find((each) => each.id === cursor.colId)?.name : "whole row";
  return (
    <p className="page__hint">
      Cursor: {row} · {column}
    </p>
  );
}
