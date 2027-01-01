// What a host may choose about presses and keys when it creates a grid, and what the grid then says of itself.
import { describe, expect, it } from "vitest";
import { createGridRuntime, createInMemoryDataSource, type GridRuntimeOptions } from "../index";

const grid: GridRuntimeOptions = {
  schema: { rootLevelName: "orders", levels: { orders: { columns: [{ id: "status" }], childLevels: [] } } },
  dataSource: createInMemoryDataSource([]),
};

describe("the interaction of a grid", () => {
  it("is with cells, of which a range can be highlighted, and with several rows, where the host chooses nothing", () => {
    expect(createGridRuntime(grid)).toMatchObject({
      interactionMode: "cell",
      cellSelection: "range",
      rowSelection: "multiple",
    });
  });

  it("has no selection of cells in a grid of whole rows, for which a host cannot ask", () => {
    const { schema, dataSource } = grid;
    // @ts-expect-error: a grid of whole rows has no cells to select.
    const options: GridRuntimeOptions = { schema, dataSource, interactionMode: "row", cellSelection: "range" };
    const runtime = createGridRuntime(options);
    expect(runtime).toMatchObject({ interactionMode: "row", rowSelection: "multiple" });
    expect(runtime).not.toHaveProperty("cellSelection");
  });
});
