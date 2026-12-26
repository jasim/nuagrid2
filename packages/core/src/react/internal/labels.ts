import type { WriteFailure } from "../../core/shared";

/** The name of a level as it is shown to the user. */
export function formatLevelLabel(levelName: string): string {
  return levelName.length === 0 ? "" : levelName[0].toUpperCase() + levelName.slice(1);
}

/** A failed save in words, with the reason when it has words of its own. `goal` is what was to become of the cell or row. */
export function formatFailure(goal: "saved" | "removed", { status, reason }: WriteFailure): string {
  const failure = status === "refused" ? `Not ${goal}` : `Couldn't confirm this was ${goal}`;
  const words = reason instanceof Error ? reason.message : reason;
  return typeof words === "string" && words !== "" ? `${failure}: ${words}` : failure;
}
