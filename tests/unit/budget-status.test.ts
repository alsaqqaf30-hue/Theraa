import { describe, expect, it } from "vitest";
import { budgetStatus, currentMonthIn, monthToDate, nextMonthDate } from "@/lib/budget/status";

describe("M12-F08 budget progress", () => {
  it("3,000 budget with 180 + 320 spent → 500 spent, 2,500 remaining", () => {
    const s = budgetStatus(300000n, 18000n + 32000n);
    expect(s).toMatchObject({ spentMinor: 50000n, remainingMinor: 250000n, overByMinor: 0n, state: "within", percentUsed: 16 });
  });

  it("over budget shows the overage, not zero (registry: 125 vs 100 → 125%, 25 over)", () => {
    const s = budgetStatus(10000n, 12500n);
    expect(s).toMatchObject({ remainingMinor: 0n, overByMinor: 2500n, state: "over", percentUsed: 125 });
  });

  it("exactly at the budget is neither remaining nor over", () => {
    expect(budgetStatus(100n, 100n)).toMatchObject({ remainingMinor: 0n, overByMinor: 0n, state: "exact", percentUsed: 100 });
  });

  it("net refunds below zero never show negative utilisation", () => {
    expect(budgetStatus(100n, -20n)).toMatchObject({ remainingMinor: 120n, percentUsed: 0, state: "within" });
  });

  it("rejects non-bigint and non-positive budgets", () => {
    expect(() => budgetStatus(0n, 1n)).toThrow(RangeError);
    // @ts-expect-error numbers are not money
    expect(() => budgetStatus(100, 1n)).toThrow(TypeError);
  });

  it("month helpers", () => {
    expect(monthToDate("2026-12")).toBe("2026-12-01");
    expect(nextMonthDate("2026-12")).toBe("2027-01-01");
    expect(nextMonthDate("2026-02")).toBe("2026-03-01");
    expect(() => monthToDate("2026-13")).toThrow();
    // 2026-11-30 21:00 UTC is already December in Dubai (UTC+4).
    expect(currentMonthIn("Asia/Dubai", new Date("2026-11-30T21:00:00Z"))).toBe("2026-12");
    expect(currentMonthIn("UTC", new Date("2026-11-30T21:00:00Z"))).toBe("2026-11");
  });
});
