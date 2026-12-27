// The one wrapper every custom action goes through.
//
// Bombadil only logs a handler that throws, so a broken action would look like
// a quiet, passing run. The wrapper keeps what was thrown on the page, and
// `noActionErrors` fails for it. A spec with custom actions exports that rule.
//
// Arguments are JSON that is equal on replay: never a random number or a time.
import { always, type Formula, type JSON } from "@antithesishq/bombadil";
import { extract, registerCustomAction, type ActionTemplate } from "@antithesishq/bombadil/browser";

type PageWithErrors = { specActionErrors?: string[] };

export function customAction<Args extends JSON[]>(
  name: string,
  perform: (window: Window, ...args: Args) => void,
): (...args: Args) => ActionTemplate {
  return registerCustomAction<Args>(name, async (_document, window, ...args) => {
    try {
      perform(window, ...args);
    } catch (error) {
      ((window as PageWithErrors).specActionErrors ??= []).push(`${name}: ${String(error)}`);
    }
  });
}

const actionErrors = extract(({ window }): string[] => (window as PageWithErrors).specActionErrors ?? []);

export const noActionErrors: Formula = always(() => (actionErrors.current as string[]).length === 0);
