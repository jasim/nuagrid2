// The two shapes nearly every rule here has: what must hold across each
// action, and a situation that a run must have been in.
import { always, eventually, next, type Formula } from "@antithesishq/bombadil";
import { keyboard, type KeyboardDigest } from "../extract/keyboard.ts";
import { lastAction, type LastAction } from "../extract/last-action.ts";
import { KEY, REFETCH_BUTTON } from "./keyboard-actions.ts";

/** A run that is to pass takes longer than this. */
export const REACH_SECONDS = 60;

type Step<Digest, Result> = (before: Digest, action: LastAction, after: Digest) => Result;

/**
 * Whether the page, before a click, had the click's target at the point where it
 * was made. In a run it always had: the click was chosen from that same state.
 * In a trace that is being shrunk the target may be elsewhere by then, and
 * without this, shrinking ends at such a click. What the browser did with the
 * click is not looked at.
 */
const isOnTarget = ({ cells, chevrons, retries, saveRetries, buttons }: KeyboardDigest, action: LastAction): boolean =>
  action.kind !== "click" ||
  [...cells, ...chevrons, ...retries, ...saveRetries, ...buttons].some(
    ({ testId, x, y }) => testId === action.testId && x === action.x && y === action.y,
  );

/** `holds` is true of every action, given what `read` says of the page before and after it. */
export const afterEachAction = <Digest>(read: () => Digest, holds: Step<Digest, boolean>): Formula =>
  always(() => {
    const before = read();
    const targets = keyboard.current as KeyboardDigest;
    return next(() => {
      const action = lastAction.current as LastAction;
      return !isOnTarget(targets, action) || holds(before, action, read());
    });
  });

/**
 * An action for which `isCase` is true is made within `REACH_SECONDS`. One goes
 * beside each rule that has a condition, which could otherwise pass without
 * ever having been tried.
 */
export const reached = <Digest>(read: () => Digest, isCase: Step<Digest, boolean>): Formula =>
  eventually(() => {
    const before = read();
    const targets = keyboard.current as KeyboardDigest;
    return next(() => {
      const action = lastAction.current as LastAction;
      return isOnTarget(targets, action) && isCase(before, action, read());
    });
  }).within(REACH_SECONDS, "seconds");

export const isKey = (action: LastAction, ...codes: number[]) => action.kind === "key" && codes.includes(action.code);
export const isClickOn = (action: LastAction, ...testIds: string[]) =>
  action.kind === "click" && testIds.includes(action.testId);
export const isClickOnA = (action: LastAction, target: "cell" | "chevron" | "retry" | "save-retry") =>
  action.kind === "click" && action.testId.startsWith(`${target}:`);

/** Tab, or a click on anything that takes focus. Only by these does the user move focus into the grid, out of it, or between host controls. */
export const isFocusMoveByUser = (action: LastAction) =>
  isKey(action, KEY.Tab) || (action.kind === "click" && !isClickOn(action, REFETCH_BUTTON));
