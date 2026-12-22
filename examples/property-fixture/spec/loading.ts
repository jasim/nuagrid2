// Runnable spec `loading`: the source answers late, fails, and changes its rows,
// while the user works by key and mouse. Every such event is an action of the
// run, so nothing depends on time.
//
//   pnpm property:test spec/loading.ts "?held&rows=4" --time-limit 90s
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "./lib/formulas.ts";
export { noActionErrors } from "./lib/custom.ts";

export * from "./properties/loading.ts";
export { focusInGridIsOnCursorBoxOrRetry, hostControlKeepsFocus, tabStopsAreTheBoxAndRetry } from "./properties/keyboard.ts";

export { loadingActions } from "./lib/loading-actions.ts";
