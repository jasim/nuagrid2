import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@strata/core/index.css";
import { deviceTimeZone, setDisplayTimeZone } from "@strata/core/react";
import { App } from "./App";
import "./example.css";

setDisplayTimeZone(deviceTimeZone());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
