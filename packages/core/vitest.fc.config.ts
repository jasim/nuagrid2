import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

// The property-test lane: every fast-check suite, run with a larger budget
// than the unit tests. `pnpm test:fc` from the root.
export default defineConfig((env) =>
  mergeConfig(viteConfig(env), {
    test: {
      include: ["src/**/*.fc.test.ts", "testing/**/*.fc.test.ts"],
      testTimeout: 60_000,
    },
  }),
);
