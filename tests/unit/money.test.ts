import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CurrencyMismatchError,
  DecimalFormatError,
  Money,
  PrecisionError,
  divideRounded,
  normalizeDecimalInput,
} from "@/lib/money";

describe("E01 Money primitive: parsing", () => {
  it("parses AED decimal strings into exact fils", () => {
    expect(Money.parse("1234.56", "AED").amountMinor).toBe(123456n);
    expect(Money.parse("0.1", "AED").amountMinor).toBe(10n);
    expect(Money.parse("-12.5", "AED").amountMinor).toBe(-1250n);
    expect(Money.parse("1,000,000.00", "AED").amountMinor).toBe(100000000n);
  });

  it("respects 3-decimal GCC currencies and 0-decimal currencies", () => {
    expect(Money.parse("1.234", "KWD").amountMinor).toBe(1234n);
    expect(Money.parse("0.5", "BHD").amountMinor).toBe(500n);
    expect(Money.parse("1500", "JPY").amountMinor).toBe(1500n);
  });

  it("accepts Arabic-Indic digits and the Arabic decimal separator", () => {
    expect(normalizeDecimalInput("١٬٢٣٤٫٥٦")).toBe("1234.56");
    expect(Money.parse("١٬٢٣٤٫٥٦", "AED").amountMinor).toBe(123456n);
    expect(Money.parse("۱۲۳٫۴", "AED").amountMinor).toBe(12340n);
  });

  it("rejects excess precision unless a rounding mode is given", () => {
    expect(() => Money.parse("1.005", "AED")).toThrow(PrecisionError);
    expect(Money.parse("1.005", "AED", "HALF_EVEN").amountMinor).toBe(100n);
    expect(Money.parse("1.015", "AED", "HALF_EVEN").amountMinor).toBe(102n);
    expect(Money.parse("1.005", "AED", "HALF_UP").amountMinor).toBe(101n);
    expect(Money.parse("-1.005", "AED", "HALF_UP").amountMinor).toBe(-101n);
  });

  it("rejects malformed input and JavaScript numbers", () => {
    for (const bad of ["", "abc", "1.2.3", "1e5", "NaN", "Infinity", "--1", "1.", ".5"]) {
      expect(() => Money.parse(bad, "AED")).toThrow(DecimalFormatError);
    }
    // @ts-expect-error numbers are intentionally not accepted
    expect(() => Money.parse(10.5, "AED")).toThrow(TypeError);
    // @ts-expect-error numbers are intentionally not accepted
    expect(() => Money.ofMinor(1050, "AED")).toThrow(TypeError);
    // @ts-expect-error unsupported currency
    expect(() => Money.parse("1", "XXX")).toThrow(RangeError);
  });

  it("avoids the classic float error: 0.1 + 0.2 === 0.3 exactly", () => {
    const sum = Money.parse("0.1", "AED").add(Money.parse("0.2", "AED"));
    expect(sum.equals(Money.parse("0.3", "AED"))).toBe(true);
    expect(sum.toDecimalString()).toBe("0.30");
  });

  it("handles amounts far beyond Number.MAX_SAFE_INTEGER without loss", () => {
    const big = Money.parse("92233720368547758.07", "AED");
    expect(big.amountMinor).toBe(9223372036854775807n);
    expect(big.toDecimalString()).toBe("92233720368547758.07");
  });
});

describe("E01 Money primitive: arithmetic", () => {
  it("adds and subtracts in the same currency only", () => {
    const a = Money.parse("100.00", "AED");
    expect(a.subtract(Money.parse("0.01", "AED")).toDecimalString()).toBe("99.99");
    expect(() => a.add(Money.parse("1", "USD"))).toThrow(CurrencyMismatchError);
    expect(() => a.compare(Money.parse("1", "USD"))).toThrow(CurrencyMismatchError);
  });

  it("multiplies by exact decimal factors with banker's rounding by default", () => {
    // 5% VAT on 10.10 = 0.505 -> 0.50 (half-even), 0.51 (half-up)
    const base = Money.parse("10.10", "AED");
    expect(base.multiply("0.05").toDecimalString()).toBe("0.50");
    expect(base.multiply("0.05", "HALF_UP").toDecimalString()).toBe("0.51");
    expect(base.multiply(3n).toDecimalString()).toBe("30.30");
  });

  it("allocates without losing or creating a single fils", () => {
    const parts = Money.parse("100.00", "AED").allocate([1n, 1n, 1n]);
    expect(parts.map((p) => p.toDecimalString())).toEqual(["33.34", "33.33", "33.33"]);
    // M06-F05 / M06-F20 style split: 60/40 of 100 totals exactly 100
    const split = Money.parse("100.00", "AED").allocate([60n, 40n]);
    expect(split.map((p) => p.toDecimalString())).toEqual(["60.00", "40.00"]);
    const neg = Money.parse("-0.05", "AED").allocate([1n, 1n]);
    expect(neg.map((p) => p.amountMinor)).toEqual([-3n, -2n]);
    expect(() => Money.parse("1", "AED").allocate([])).toThrow(RangeError);
    expect(() => Money.parse("1", "AED").allocate([0n, 0n])).toThrow(RangeError);
  });

  it("property: allocation always sums to the original amount", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n }),
        fc.array(fc.bigInt({ min: 0n, max: 10_000n }), { minLength: 1, maxLength: 12 }).filter((r) => r.some((x) => x > 0n)),
        (minor, ratios) => {
          const m = Money.ofMinor(minor, "AED");
          const parts = m.allocate(ratios);
          const total = parts.reduce((acc, p) => acc + p.amountMinor, 0n);
          return total === minor && parts.every((p, i) => ratios[i] !== 0n || p.amountMinor === 0n);
        },
      ),
      { numRuns: 500 },
    );
  });

  it("property: parse(toDecimalString(x)) round-trips exactly for every currency precision", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -(10n ** 17n), max: 10n ** 17n }), fc.constantFrom("AED", "KWD", "JPY") , (minor, cur) => {
        const m = Money.ofMinor(minor, cur as "AED");
        return Money.parse(m.toDecimalString(), m.currency).equals(m);
      }),
      { numRuns: 500 },
    );
  });

  it("property: addition is associative and commutative (no float drift)", () => {
    const arb = fc.bigInt({ min: -(10n ** 14n), max: 10n ** 14n }).map((n) => Money.ofMinor(n, "AED"));
    fc.assert(
      fc.property(arb, arb, arb, (a, b, c) => a.add(b).add(c).equals(a.add(b.add(c))) && a.add(b).equals(b.add(a))),
      { numRuns: 500 },
    );
  });
});

describe("E01 rounding helper", () => {
  it("implements HALF_EVEN, HALF_UP and TRUNCATE symmetrically", () => {
    expect(divideRounded(25n, 10n, "HALF_EVEN")).toBe(2n);
    expect(divideRounded(35n, 10n, "HALF_EVEN")).toBe(4n);
    expect(divideRounded(-25n, 10n, "HALF_EVEN")).toBe(-2n);
    expect(divideRounded(25n, 10n, "HALF_UP")).toBe(3n);
    expect(divideRounded(-25n, 10n, "HALF_UP")).toBe(-3n);
    expect(divideRounded(29n, 10n, "TRUNCATE")).toBe(2n);
    expect(divideRounded(-29n, 10n, "TRUNCATE")).toBe(-2n);
    expect(divideRounded(26n, -10n, "HALF_EVEN")).toBe(-3n);
    expect(() => divideRounded(1n, 0n, "HALF_EVEN")).toThrow(RangeError);
  });
});

describe("Money formatting (M25-F14)", () => {
  it("formats with the currency's full precision in Arabic and English", () => {
    const m = Money.parse("1234.5", "AED");
    const en = m.format("en");
    expect(en).toContain("1,234.50");
    expect(en).toContain("AED");
    const ar = m.format("ar");
    expect(ar).toContain("1,234.50");
    expect(ar).toContain("د.إ");
    expect(m.format("ar", { arabicDigits: true })).toContain("١٬٢٣٤٫٥٠");
    expect(Money.parse("1.5", "KWD").format("en")).toContain("1.500");
  });

  it("serialises to JSON as a string so no float appears on the wire", () => {
    expect(JSON.stringify(Money.parse("10.25", "AED"))).toBe('{"amountMinor":"1025","currency":"AED"}');
    expect(Money.fromJSON({ amountMinor: "1025", currency: "AED" }).toDecimalString()).toBe("10.25");
    expect(() => Money.fromJSON({ amountMinor: "10.25", currency: "AED" })).toThrow(RangeError);
  });
});
