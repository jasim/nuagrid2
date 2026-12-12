// Runnable spec `smoke`: Bombadil's default rules plus the one stub property,
// driven by a single Wait action.
//
//   pnpm property:test spec/smoke.ts --time-limit 10s
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "./lib/formulas.ts";

export { gridRenders } from "./properties/structure.ts";

import { weighted } from "@antithesishq/bombadil/browser";
import { wait } from "./lib/actions.ts";

export const smokeActions = weighted([[1, wait]]);
