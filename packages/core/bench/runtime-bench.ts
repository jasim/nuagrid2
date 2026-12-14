import { makeEntityRowId, rootPath, rowIdKey } from "../src/core/index";

// A deliberately small benchmark stub. Replace the body with the core's
// hot path once there is one. Run `pnpm bench` from the repository root.
const OPERATIONS = Number(process.env.BENCH_OPERATIONS ?? 100_000);
const root = rootPath("orders");

const start = performance.now();
let characters = 0;
for (let index = 0; index < OPERATIONS; index++) {
  characters += rowIdKey(makeEntityRowId(root, `row-${index}`)).length;
}
const elapsed = performance.now() - start;

console.log(
  `core bench: ${OPERATIONS} calls in ${elapsed.toFixed(1)} ms ` +
    `(${((elapsed / OPERATIONS) * 1000).toFixed(3)} µs/call; ${characters} chars)`,
);
