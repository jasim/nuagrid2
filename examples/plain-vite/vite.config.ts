import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// A browser tells a page its total memory only when the page is isolated from other origins.
const ISOLATED = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };

// In dev, read @nuagrid2/core from its source through the package's
// `nuagrid2:source` export condition, so edits in packages/core reload here
// without a rebuild. The production build reads the package's dist/, as a
// published consumer would.
export default defineConfig(({ command }) => ({
  plugins: [react()],
  resolve:
    command === "serve"
      ? { conditions: ["nuagrid2:source", "module", "browser", "development|production"] }
      : undefined,
  server: { headers: ISOLATED },
  preview: { headers: ISOLATED },
  build: {
    rolldownOptions: {
      input: ["index.html", "groups.html", "pages.html", "accounts.html", "open.html", "selection.html", "scale.html"],
    },
  },
}));
