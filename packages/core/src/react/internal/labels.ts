import type { WriteFailure } from "../../core/shared";
import type { LevelSchema } from "../schema";

/** What the user reads for a level: its `label`, or its name with a capital letter. */
export function formatLevelLabel({ name, label }: Pick<LevelSchema, "name" | "label">): string {
  return label ?? name.charAt(0).toUpperCase() + name.slice(1);
}

/** A failed save in words, with the reason when it has words of its own. `goal` is what was to become of the cell or row. */
export function formatFailure(goal: "saved" | "removed", { status, reason }: WriteFailure): string {
  const failure = status === "refused" ? `Not ${goal}` : `Couldn't confirm this was ${goal}`;
  const words = reason instanceof Error ? reason.message : reason;
  return typeof words === "string" && words !== "" ? `${failure}: ${words}` : failure;
}
