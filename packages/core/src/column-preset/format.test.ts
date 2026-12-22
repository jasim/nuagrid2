import { describe, expect, it } from "vitest";
import { formatCurrency, formatDate, formatTimestamp } from "./format";
import { parseTimeZone } from "./temporal";

describe("cell text", () => {
  const kolkata = parseTimeZone("Asia/Kolkata");

  it("writes a date as the day it names, and a moment in a date column as the day it falls on in the zone", () => {
    expect(formatDate("2026-08-23", kolkata)).toBe("2026-08-23");
    expect(formatDate("2026-08-23T20:00:00Z", kolkata)).toBe("2026-08-24");
  });

  it("writes a timestamp to the minute on the zone's clock", () => {
    expect(formatTimestamp("2026-08-23T11:08:45Z", kolkata)).toBe("2026-08-23 16:38");
    expect(formatTimestamp("2026-08-23T11:08:45Z", parseTimeZone("America/New_York"))).toBe("2026-08-23 07:08");
  });

  it("keeps two decimals on a currency amount", () => {
    // The digits and the separator are the machine's locale's: "5.00", "5,00" or "٥٫٠٠".
    expect(formatCurrency(5)).toMatch(/^\p{Nd}\P{Nd}\p{Nd}{2}$/u);
  });
});
