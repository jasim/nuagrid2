// Bombadil's four default rules. Re-exported by name so a spec can import
// this module and get them without importing `browser/defaults`.
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";
