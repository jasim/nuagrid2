import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// `pnpm checks`, run here so that `pnpm test` fails when it does. What it
// checks, and how to mend a ledger, is at the top of `scripts/checks.mjs`.
const checksScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/checks.mjs");

it("pnpm checks finds no offence", () => {
  const run = spawnSync(process.execPath, [checksScript], { encoding: "utf8" });
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
}, 60_000);
