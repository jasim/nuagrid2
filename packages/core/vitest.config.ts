import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

// DOM tests opt in with a `// @vitest-environment happy-dom` comment; the rest
// run in Node. Fast-check suites live in *.fc.test.ts and run through
// `pnpm test:fc` (vitest.fc.config.ts), keeping `pnpm test` fast and
// deterministic.
export default defineConfig((env) =>
  mergeConfig(viteConfig(env), {
    test: {
      include: ["src/**/*.test.ts?(x)", "testing/**/*.test.ts?(x)"],
      exclude: ["**/*.fc.test.ts", "**/node_modules/**", "**/dist/**"],
    },
  }),
);
