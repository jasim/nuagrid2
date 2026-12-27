// The user works by key and mouse in a small box, scrolls it, and the source
// rewrites an order now and then. A custom action scrolls, since a wheel's
// scroll goes on after its action.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { keyboard, type KeyboardDigest } from "../extract/keyboard.ts";
import { scroll, type ScrollDigest } from "../extract/scroll.ts";
import { customAction } from "./custom.ts";
import { changeRows } from "./loading-actions.ts";
import { KEY, keyboardActions, press, refetchClicks } from "./keyboard-actions.ts";

const scrollBox = customAction("scrollBox", ({ document }, left: number, top: number) =>
  document.querySelector('[data-testid="scroll-box"]')!.scrollTo({ left, top, behavior: "instant" }),
);

const page = () => keyboard.current as KeyboardDigest;

const scrolls = actions(() => {
  const { maxLeft, maxTop } = scroll.current as ScrollDigest;
  const parts = [0, 0.25, 0.5, 0.75, 1];
  return parts.flatMap((x) => parts.map((y) => scrollBox(Math.round(maxLeft * x), Math.round(maxTop * y))));
});

const rewrites = actions(() =>
  page().chevrons.map(({ testId }) =>
    changeRows({ do: "rewrite", levelLabel: "orders", rowKey: testId.slice("chevron:".length) }),
  ),
);

/** Keys that go back to a cursor out of view, often without moving it. */
const keysBackToCursor = actions(() =>
  page().focus === "box" && !(scroll.current as ScrollDigest).isCursorInView ? [press(KEY.Home), press(KEY.End)] : [],
);

export const scrollActions = weighted([
  [60, keyboardActions],
  [12, scrolls],
  [6, rewrites],
  [8, keysBackToCursor],
  [3, refetchClicks],
]);
