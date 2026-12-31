import { countPageListeners } from "./page-listeners";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { parseTimeZone, setDisplayTimeZone } from "@nuagrid2/core/react";
import "@nuagrid2/core/index.css";
import "./fixture.css";
import { seedOrders } from "../../plain-vite/src/orders";
import { App } from "./App";
import "./fixture";
import { createOrders, createOrdersStore } from "./orders-store";

setDisplayTimeZone(parseTimeZone("America/New_York"));

// The address says which page a spec runs on:
//   ?rows=N   N generated orders in place of the plain example's seven
//   ?held     fetches wait until the spec answers them
//   ?saves    cells can be edited, and are saved or refused at once
//   ?new-rows an order's lines end in a blank row, into which a new one is typed, and failed saves are listed below the grid
//   ?box      the grid is in a small box that scrolls both ways
const options = new URLSearchParams(location.search);
const rowCount = options.get("rows");
const store = createOrdersStore(rowCount === null ? seedOrders : createOrders(Number(rowCount)), {
  isHeld: options.has("held"),
  isSaving: options.has("saves"),
});

const root = createRoot(document.getElementById("root")!);
window.fixture = { store, countPageListeners, listenerCountBeforeGrid: countPageListeners() };

root.render(
  <StrictMode>
    <App dataSource={store.dataSource} isInScrollBox={options.has("box")} canAddLines={options.has("new-rows")} />
  </StrictMode>,
);
