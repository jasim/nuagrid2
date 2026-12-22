// Everything the loading spec does, and clicks on the button that unmounts the
// grid and mounts another.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { keyboard, type KeyboardDigest } from "../extract/keyboard.ts";
import { click } from "./keyboard-actions.ts";
import { loadingActions } from "./loading-actions.ts";

export const MOUNT_TOGGLE = "mount-toggle";

const mountToggleClicks = actions(() =>
  (keyboard.current as KeyboardDigest).buttons.filter(({ testId }) => testId === MOUNT_TOGGLE).map(click),
);

export const unmountActions = weighted([
  [20, loadingActions],
  [1, mountToggleClicks],
]);
