// Runnable spec `editing`: text typed into a cell's editor, and every way out of
// the editor, in a real browser. Where focus goes when an editor is removed, and
// what the browser does with a key or a press before the grid hears of it, is
// not the same in happy-dom.
//
//   pnpm property:test spec/editing.ts --time-limit 90s
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "./lib/formulas.ts";

export * from "./properties/editing.ts";

export { editingActions } from "./lib/editing-actions.ts";
