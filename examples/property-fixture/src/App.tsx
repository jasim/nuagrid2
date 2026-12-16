import {
  Grid,
  identifier,
  createInMemoryDataSource,
  text,
  type GridSchema,
  type TreeNode,
} from "@strata/core/react";

const fixtureSchema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        identifier({ id: "id", name: "ID", width: { min: 100, max: 120 } }),
        text({ id: "name", name: "Name", width: { min: 180 } }),
      ],
    },
  },
};

const fixtureData: TreeNode[] = [
  { rowKey: "1", levelName: "items", values: { id: "ITEM-1", name: "Alpha" } },
  { rowKey: "2", levelName: "items", values: { id: "ITEM-2", name: "Beta" } },
];

const fixtureSource = createInMemoryDataSource(fixtureData);

/** The Bombadil page: one renderer over minimal static data. */
export function App() {
  return (
    <main className="fixture">
      <Grid schema={fixtureSchema} dataSource={fixtureSource} />
    </main>
  );
}
