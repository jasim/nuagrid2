import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@nuagrid2/core/index.css";
import { deviceTimeZone, setDisplayTimeZone } from "@nuagrid2/core/react";
import { App } from "./App";

setDisplayTimeZone(deviceTimeZone());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
