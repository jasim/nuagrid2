import { Grid, createInMemoryDataSource } from "@strata/core/react";
import { ordersSchema, seedOrders } from "./orders";

const orders = createInMemoryDataSource(seedOrders);

export function App() {
  return (
    <main className="page">
      <p className="page__eyebrow">Nuagrid 2</p>
      <div className="page__grid">
        <Grid schema={ordersSchema} dataSource={orders} defaultDetailsExpanded="all" />
      </div>
      <p className="page__hint">
        Edit <code>packages/core/src</code> and this page hot-reloads.
      </p>
    </main>
  );
}
