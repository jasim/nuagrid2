import { describe, expect, it } from "vitest";
import { createSelectChoiceFormatter } from "./choice";
import { formatText } from "./format";
import type { SelectPreset } from "./preset";

const status: SelectPreset = {
  kind: "select",
  layout: { align: "left", width: "select" },
  select: { options: [{ value: "in_progress", label: "In progress" }] },
};

describe("the text of a select value", () => {
  it("is its option's label, and the value itself when no option has it", () => {
    const textOf = createSelectChoiceFormatter(status, formatText);
    expect(textOf("in_progress")).toBe("In progress");
    expect(textOf("archived")).toBe("archived");
  });
});
