// Runnable spec `scroll`: what scrolls the box around the grid, and what must
// not.
//
//   pnpm property:test spec/scroll.ts "?rows=12&box" --time-limit 90s
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "./lib/formulas.ts";
export { noActionErrors } from "./lib/custom.ts";

export * from "./properties/scroll.ts";

export { scrollActions } from "./lib/scroll-actions.ts";
