import { describe, expect, it } from "vitest";
import { matchRule, normMerchant } from "@/lib/capture/merchant";

describe("M06-F13 merchant normalisation", () => {
  it("two spellings normalise to comparable text", () => {
    expect(normMerchant("CARREFOUR MOE #123 DUBAI AE")).toBe("carrefour moe");
    expect(normMerchant("Carrefour, M.O.E. L.L.C")).toBe("carrefour moe");
    expect(normMerchant("مطعم السعادة - فرع ٢")).toBe("مطعم السعاده");
  });
});

describe("M10-F06 rule precedence", () => {
  const rules = [
    { id: "a", priority: 100, phrases: ["carrefour"], kind: null, categoryId: "groceries", accountId: null },
    { id: "b", priority: 10, phrases: ["carrefour pharmacy"], kind: "expense" as const, categoryId: "health", accountId: null },
    { id: "c", priority: 100, phrases: ["salary"], kind: "income" as const, categoryId: "salary", accountId: "bank" },
  ];
  it("lower priority number wins; kind must match; whole words only", () => {
    expect(matchRule(rules, "CARREFOUR PHARMACY MOE", "expense")?.id).toBe("b");
    expect(matchRule(rules, "Carrefour city centre", "expense")?.id).toBe("a");
    expect(matchRule(rules, "salary december", "expense")).toBeNull();
    expect(matchRule(rules, "salary december", "income")?.id).toBe("c");
    expect(matchRule(rules, "carrefourx", "expense")).toBeNull();
  });
});
