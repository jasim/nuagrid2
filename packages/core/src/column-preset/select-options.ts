import type { SelectOption } from "./types";

export function normalizeSelectOptions(
  options: readonly (SelectOption | string)[],
): readonly SelectOption[] {
  return options.map((option) =>
    typeof option === "string" ? { value: option, label: option } : option,
  );
}
