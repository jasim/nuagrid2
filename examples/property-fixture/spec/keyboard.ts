// Runnable spec `keyboard`: the cursor and keyboard focus under random keys and
// clicks, in a real browser. A cell that is removed fires no focus-out in
// happy-dom, so that focus follows the cursor then is held here.
//
//   pnpm property:test spec/keyboard.ts --time-limit 90s
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "./lib/formulas.ts";

export * from "./properties/keyboard.ts";

export { keyboardActions } from "./lib/keyboard-actions.ts";
