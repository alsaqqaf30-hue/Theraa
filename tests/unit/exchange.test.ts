import { describe, expect, it } from "vitest";
import { Money, convert, convertInverse } from "@/lib/money";

describe("E01 / M04-F07 exact currency conversion", () => {
  it("converts USD to AED at the 3.6725 peg exactly", () => {
    const usd = Money.parse("100.00", "USD");
    expect(convert(usd, "AED", "3.6725").toDecimalString()).toBe("367.25");
    expect(convert(Money.parse("0.01", "USD"), "AED", "3.6725").toDecimalString()).toBe("0.04");
  });

  it("handles different minor units (AED 2dp -> KWD 3dp)", () => {
    // 1 AED = 0.083612 KWD (synthetic rate)
    expect(convert(Money.parse("1000.00", "AED"), "KWD", "0.083612").toDecimalString()).toBe("83.612");
    expect(convert(Money.parse("1.234", "KWD"), "AED", "11.9601").toDecimalString()).toBe("14.76");
  });

  it("divides by an inverse-quoted snapshot (AED per USD stored, converting AED->USD)", () => {
    expect(convertInverse(Money.parse("367.25", "AED"), "USD", "3.6725").toDecimalString()).toBe("100.00");
  });

  it("returns the same amount for same-currency conversion and rejects bad rates", () => {
    const m = Money.parse("5", "AED");
    expect(convert(m, "AED", "2")).toBe(m);
    expect(() => convert(m, "USD", "0")).toThrow(RangeError);
    expect(() => convert(m, "USD", "-1")).toThrow(RangeError);
    expect(() => convert(m, "USD", "abc")).toThrow();
  });

  it("preserves the original amount (conversion never mutates)", () => {
    const usd = Money.parse("12.34", "USD");
    convert(usd, "AED", "3.6725");
    expect(usd.toDecimalString()).toBe("12.34");
    expect(Object.isFrozen(usd)).toBe(true);
  });
});
