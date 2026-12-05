import { describe, expect, it } from "vitest";
import { addDays, parseCapture, todayIn } from "@/lib/capture/parse";

// 2026-12-05 21:30 UTC = 2026-12-06 01:30 in Dubai (UTC+4): "today" in Dubai is the 6th.
const LATE_UTC = new Date("2026-12-05T21:30:00Z");
const NOON = new Date("2026-12-05T08:00:00Z");
const opts = { timeZone: "Asia/Dubai", defaultCurrency: "AED", now: NOON };

describe("parseCapture: English", () => {
  it("parses a simple expense", () => {
    const [i] = parseCapture("Spent 35 AED on lunch", opts);
    expect(i).toMatchObject({ kind: "expense", amount: "35", currency: "AED", date: "2026-12-05" });
    expect(i.categoryKeys).toContain("dining");
    expect(i.description.toLowerCase()).toContain("lunch");
    expect(i.warnings).toContain("date_assumed");
  });

  it("parses number words and flags them for confirmation", () => {
    const [i] = parseCapture("paid fifteen dirhams for coffee yesterday", opts);
    expect(i.amount).toBe("15");
    expect(i.date).toBe("2026-12-04");
    expect(i.warnings).toContain("amount_from_words");
  });

  it("handles 'one hundred and fifty dollars hotel'", () => {
    const [i] = parseCapture("one hundred and fifty dollars hotel", opts);
    expect(i).toMatchObject({ amount: "150", currency: "USD" });
    expect(i.categoryKeys).toContain("travel");
  });

  it("detects income", () => {
    const [i] = parseCapture("received 2500 salary", opts);
    expect(i.kind).toBe("income");
    expect(i.amount).toBe("2500");
  });
});

describe("parseCapture: Arabic and Gulf dialect", () => {
  it("parses Arabic-Indic digits and currency", () => {
    const [i] = parseCapture("دفعت ٤٥ درهم غدا", opts);
    expect(i).toMatchObject({ amount: "45", currency: "AED" });
    expect(i.categoryKeys).toContain("dining");
  });

  it("splits one Gulf sentence with two expenses in two currencies", () => {
    const items = parseCapture("أمس دفعت ٢٥ درهم قهوة و١٥٠ دولار فندق", opts);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ amount: "25", currency: "AED", date: "2026-12-04" });
    expect(items[0].categoryKeys).toContain("dining");
    expect(items[1]).toMatchObject({ amount: "150", currency: "USD", date: "2026-12-04" });
    expect(items[1].categoryKeys).toContain("travel");
  });

  it("splits spoken numbers with two currencies", () => {
    const items = parseCapture("البارحة صرفت خمسطعش درهم تاكسي وخمسين ريال سعودي غدا", opts);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ amount: "15", currency: "AED", date: "2026-12-04" });
    expect(items[0].categoryKeys).toContain("transport_taxi");
    expect(items[1]).toMatchObject({ amount: "50", currency: "SAR" });
    expect(items[0].warnings).toContain("amount_from_words");
  });

  it("distinguishes 15 (خمسة عشر / خمسطعش) from 50 (خمسين)", () => {
    expect(parseCapture("خمسة عشر درهم", opts)[0].amount).toBe("15");
    expect(parseCapture("خمسطعش درهم", opts)[0].amount).toBe("15");
    expect(parseCapture("خمسين درهم", opts)[0].amount).toBe("50");
    expect(parseCapture("خمسة وعشرين درهم", opts)[0].amount).toBe("25");
    expect(parseCapture("مية وخمسين درهم", opts)[0].amount).toBe("150");
    expect(parseCapture("ألفين درهم ايجار", opts)[0].amount).toBe("2000");
    expect(parseCapture("ثلاث آلاف درهم", opts)[0].amount).toBe("3000");
  });

  it("computes 'yesterday' in Dubai time, not UTC", () => {
    expect(todayIn("Asia/Dubai", LATE_UTC)).toBe("2026-12-06");
    const [i] = parseCapture("امس ٢٠ درهم بنزين", { ...opts, now: LATE_UTC });
    expect(i.date).toBe("2026-12-05");
    expect(i.categoryKeys[0]).toBe("transport_fuel");
  });

  it("handles 'أول أمس'", () => {
    expect(parseCapture("أول أمس ١٠ دراهم موقف", opts)[0].date).toBe("2026-12-03");
  });

  it("flags an ambiguous riyal instead of guessing", () => {
    const [i] = parseCapture("٣٠ ريال قهوة", opts);
    expect(i.currency).toBeNull();
    expect(i.warnings).toContain("currency_ambiguous");
  });

  it("assumes the base currency when none is said and says so", () => {
    const [i] = parseCapture("٣٠ بقالة", opts);
    expect(i.currency).toBe("AED");
    expect(i.warnings).toContain("currency_assumed");
  });

  it("detects a cash/card hint and a workspace mention without choosing it", () => {
    const [i] = parseCapture("٢٠٠ درهم مورد كاش الشركة", opts);
    expect(i.accountHint).toBe("cash");
    expect(i.workspaceHint).toBe("business");
    expect(i.warnings).toContain("workspace_mentioned");
  });

  it("returns one incomplete item when no amount is present", () => {
    const items = parseCapture("قهوة أمس", opts);
    expect(items).toHaveLength(1);
    expect(items[0].amount).toBeNull();
    expect(items[0].categoryKeys).toContain("dining");
  });

  it("returns nothing for empty text", () => {
    expect(parseCapture("   ", opts)).toEqual([]);
  });

  it("addDays crosses month boundaries", () => {
    expect(addDays("2026-12-01", -1)).toBe("2026-11-30");
  });
});
