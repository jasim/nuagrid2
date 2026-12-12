import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, read @strata/core from its source through the package's
// `strata:source` export condition, so edits in packages/core reload here
// without a rebuild. The production build reads the package's dist/, as a
// published consumer would.
export default defineConfig(({ command }) => ({
  plugins: [react()],
  resolve:
    command === "serve"
      ? { conditions: ["strata:source", "module", "browser", "development|production"] }
      : undefined,
}));
