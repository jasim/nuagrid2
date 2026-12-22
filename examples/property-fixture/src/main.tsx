import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { parseTimeZone, setDisplayTimeZone } from "@strata/core/react";
import "@strata/core/index.css";
import "./fixture.css";
import { App } from "./App";

setDisplayTimeZone(parseTimeZone("America/New_York"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
