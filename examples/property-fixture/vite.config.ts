import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Builds the test page. Property runs target a production build and read
// @nuagrid2/core from source through `nuagrid2:source`, so traces and coverage
// point at package source. The build stays unminified with source maps.
export default defineConfig({
  plugins: [react()],
  resolve: {
    conditions: ["nuagrid2:source", "module", "browser", "development|production"],
  },
  build: {
    minify: false,
    sourcemap: true,
  },
});
