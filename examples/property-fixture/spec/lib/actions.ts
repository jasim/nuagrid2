// The only action the stub page needs. Keeping one unconditional action means
// the composed action tree is never empty.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";

export const wait: ActionGenerator<ActionTemplate> = actions(() => ["Wait"]);
