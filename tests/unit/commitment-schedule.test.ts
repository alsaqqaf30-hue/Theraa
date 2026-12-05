import { describe, expect, it } from "vitest";
import { occurrencesBetween } from "@/lib/commitments/schedule";

describe("commitment recurrence (M14-F01/F08)", () => {
  it("monthly rent creates exactly one occurrence per month", () => {
    const s = { frequency: "monthly" as const, interval: 1, startDate: "2026-01-05", monthEndRule: "last_day" as const };
    expect(occurrencesBetween(s, "2026-01-01", "2026-06-30")).toEqual(["2026-01-05", "2026-02-05", "2026-03-05", "2026-04-05", "2026-05-05", "2026-06-05"]);
  });

  it("day 31 resolves to the last day of February (last_day) or is skipped (skip)", () => {
    const base = { frequency: "monthly" as const, interval: 1, startDate: "2026-01-31" };
    expect(occurrencesBetween({ ...base, monthEndRule: "last_day" }, "2026-02-01", "2026-04-30")).toEqual(["2026-02-28", "2026-03-31", "2026-04-30"]);
    expect(occurrencesBetween({ ...base, monthEndRule: "skip" }, "2026-02-01", "2026-04-30")).toEqual(["2026-03-31"]);
    expect(occurrencesBetween({ ...base, monthEndRule: "last_day" }, "2028-02-01", "2028-02-29")).toEqual(["2028-02-29"]);
  });

  it("weekly, every two weeks, respects the end date", () => {
    const s = { frequency: "weekly" as const, interval: 2, startDate: "2026-12-01", endDate: "2026-12-31", monthEndRule: "last_day" as const };
    expect(occurrencesBetween(s, "2026-12-01", "2027-03-01")).toEqual(["2026-12-01", "2026-12-15", "2026-12-29"]);
  });

  it("yearly on 29 Feb", () => {
    const s = { frequency: "yearly" as const, interval: 1, startDate: "2028-02-29", monthEndRule: "last_day" as const };
    expect(occurrencesBetween(s, "2028-01-01", "2030-12-31")).toEqual(["2028-02-29", "2029-02-28", "2030-02-28"]);
  });

  it("once is a single occurrence and nothing before the start date", () => {
    expect(occurrencesBetween({ frequency: "once", interval: 1, startDate: "2026-12-10", monthEndRule: "last_day" }, "2026-12-01", "2026-12-31")).toEqual(["2026-12-10"]);
    expect(occurrencesBetween({ frequency: "monthly", interval: 1, startDate: "2026-12-10", monthEndRule: "last_day" }, "2026-01-01", "2026-11-30")).toEqual([]);
  });
});
