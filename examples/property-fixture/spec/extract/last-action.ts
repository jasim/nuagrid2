// The action Bombadil made last, as the rules name it.
import type { JSON } from "@antithesishq/bombadil";
import { extract, type State } from "@antithesishq/bombadil/browser";

export type LastAction =
  | { kind: "key"; code: number }
  | { kind: "click"; testId: string; x: number; y: number }
  | { kind: "custom"; name: string; arguments: JSON[] }
  | { kind: "other" };

// At run time a fingerprint's fields are in snake case and a custom action's
// `args` are `arguments`, whatever their types say.
type RawAction =
  | {
      PressKey?: { code: number };
      Click?: { fingerprint?: { test_id?: string; testId?: string }; point: { x: number; y: number } };
      Custom?: { name: string; arguments: JSON[] };
    }
  | string
  | null;

export const lastAction = extract((state: State): LastAction => {
  const raw = state.lastAction as unknown as RawAction;
  if (raw === null || typeof raw === "string") return { kind: "other" };
  if (raw.PressKey) return { kind: "key", code: raw.PressKey.code };
  if (raw.Click) {
    const { fingerprint, point } = raw.Click;
    return { kind: "click", testId: fingerprint?.test_id ?? fingerprint?.testId ?? "", ...point };
  }
  if (raw.Custom) return { kind: "custom", name: raw.Custom.name, arguments: raw.Custom.arguments };
  return { kind: "other" };
});
