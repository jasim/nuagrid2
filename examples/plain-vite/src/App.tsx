import { Grid } from "@strata/core/react";
import { ordersSchema, seedOrders } from "./orders";

export function App() {
  return (
    <main className="page">
      <p className="page__eyebrow">Nuagrid 2</p>
      <div className="page__grid">
        <Grid schema={ordersSchema} data={seedOrders} defaultExpanded="all" />
      </div>
      <p className="page__hint">
        Edit <code>packages/core/src</code> and this page hot-reloads.
      </p>
    </main>
  );
}
