// Runnable spec `new-rows`: text typed into the blank row below an order's
// lines, and what becomes of the row it makes. The row is drawn as another
// element once it is saved, and a browser takes focus from the one that goes,
// which happy-dom does not do in the same order.
//
//   pnpm property:test spec/new-rows.ts --time-limit 90s
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "./lib/formulas.ts";

export * from "./properties/new-rows.ts";

export { newRowActions } from "./lib/new-row-actions.ts";
