// What the page hands the specs, as `window.fixture`.
import type { OrdersStore } from "./orders-store";

export type Fixture = {
  readonly store: OrdersStore;
  /** How many event listeners the page holds now. */
  countPageListeners(): number;
  /** How many it held before the first grid was mounted. */
  readonly listenerCountBeforeGrid: number;
};

declare global {
  interface Window {
    fixture: Fixture;
  }
}
