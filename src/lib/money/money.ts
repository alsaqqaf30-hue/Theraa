/**
 * Money: an immutable amount in integer minor units (e.g. fils) of one
 * currency. This is the only representation THARAA uses for authoritative
 * amounts. JavaScript `number` is rejected at the boundary to prevent float
 * contamination; parse decimal strings or pass bigint minor units instead.
 */
import { CURRENCIES, type CurrencyCode, isCurrencyCode, minorUnitOf } from "./currencies";
import { divideRounded, parseDecimal, pow10, type RoundingMode } from "./decimal";

export class CurrencyMismatchError extends Error {
  constructor(a: string, b: string) {
    super(`Currency mismatch: ${a} vs ${b}`);
    this.name = "CurrencyMismatchError";
  }
}

export class PrecisionError extends Error {
  constructor(input: string, currency: string, minorUnit: number) {
    super(`"${input}" has more than ${minorUnit} decimal places for ${currency}`);
    this.name = "PrecisionError";
  }
}

export interface MoneyJSON {
  amountMinor: string;
  currency: CurrencyCode;
}

export class Money {
  private constructor(
    readonly amountMinor: bigint,
    readonly currency: CurrencyCode,
  ) {
    Object.freeze(this);
  }

  static ofMinor(amountMinor: bigint, currency: CurrencyCode): Money {
    if (typeof amountMinor !== "bigint") {
      throw new TypeError("Money.ofMinor requires a bigint; JavaScript numbers are not accepted for money");
    }
    if (!isCurrencyCode(currency)) throw new RangeError(`Unsupported currency: ${String(currency)}`);
    return new Money(amountMinor, currency);
  }

  static zero(currency: CurrencyCode): Money {
    return Money.ofMinor(0n, currency);
  }

  /**
   * Parse a decimal string ("1234.5", "١٬٢٣٤٫٥٠"). Extra precision beyond the
   * currency's minor unit throws unless a rounding mode is supplied.
   */
  static parse(input: string, currency: CurrencyCode, rounding?: RoundingMode): Money {
    if (typeof input !== "string") {
      throw new TypeError("Money.parse requires a string; JavaScript numbers are not accepted for money");
    }
    if (!isCurrencyCode(currency)) throw new RangeError(`Unsupported currency: ${String(currency)}`);
    const { coefficient, scale } = parseDecimal(input);
    const mu = minorUnitOf(currency);
    if (scale <= mu) return new Money(coefficient * pow10(mu - scale), currency);
    if (!rounding) throw new PrecisionError(input, currency, mu);
    return new Money(divideRounded(coefficient, pow10(scale - mu), rounding), currency);
  }

  static fromJSON(json: MoneyJSON): Money {
    if (!/^-?\d+$/.test(json.amountMinor)) throw new RangeError("amountMinor must be an integer string");
    return Money.ofMinor(BigInt(json.amountMinor), json.currency);
  }

  static sum(items: readonly Money[], currency: CurrencyCode): Money {
    return items.reduce((acc, m) => acc.add(m), Money.zero(currency));
  }

  get minorUnit(): number {
    return minorUnitOf(this.currency);
  }

  private assertSameCurrency(other: Money): void {
    if (other.currency !== this.currency) throw new CurrencyMismatchError(this.currency, other.currency);
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.amountMinor + other.amountMinor, this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.amountMinor - other.amountMinor, this.currency);
  }

  negate(): Money {
    return new Money(-this.amountMinor, this.currency);
  }

  abs(): Money {
    return this.amountMinor < 0n ? this.negate() : this;
  }

  /** Multiply by an exact decimal factor given as a string (e.g. "0.05", "1.5"). */
  multiply(factor: string | bigint, rounding: RoundingMode = "HALF_EVEN"): Money {
    if (typeof factor === "bigint") return new Money(this.amountMinor * factor, this.currency);
    if (typeof factor !== "string") throw new TypeError("factor must be a decimal string or bigint");
    const { coefficient, scale } = parseDecimal(factor);
    return new Money(divideRounded(this.amountMinor * coefficient, pow10(scale), rounding), this.currency);
  }

  /**
   * Split into parts proportional to integer ratios. The parts always sum to
   * exactly this amount; leftover minor units go to the parts with the largest
   * remainders (ties: earlier parts first).
   */
  allocate(ratios: readonly bigint[]): Money[] {
    if (ratios.length === 0) throw new RangeError("allocate requires at least one ratio");
    if (ratios.some((r) => typeof r !== "bigint" || r < 0n)) throw new RangeError("ratios must be non-negative bigints");
    const total = ratios.reduce((a, b) => a + b, 0n);
    if (total === 0n) throw new RangeError("ratios must not all be zero");

    const sign = this.amountMinor < 0n ? -1n : 1n;
    const amount = this.amountMinor * sign;
    const parts = ratios.map((r) => (amount * r) / total);
    const remainders = ratios.map((r, i) => ({ i, rem: (amount * r) % total }));
    let leftover = amount - parts.reduce((a, b) => a + b, 0n);
    remainders.sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
    for (const { i } of remainders) {
      if (leftover === 0n) break;
      if (ratios[i] === 0n) continue;
      parts[i] += 1n;
      leftover -= 1n;
    }
    return parts.map((p) => new Money(p * sign, this.currency));
  }

  compare(other: Money): -1 | 0 | 1 {
    this.assertSameCurrency(other);
    return this.amountMinor === other.amountMinor ? 0 : this.amountMinor < other.amountMinor ? -1 : 1;
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.amountMinor === other.amountMinor;
  }

  isZero(): boolean {
    return this.amountMinor === 0n;
  }

  isNegative(): boolean {
    return this.amountMinor < 0n;
  }

  isPositive(): boolean {
    return this.amountMinor > 0n;
  }

  /** Exact decimal string with the currency's full precision, e.g. "-12.50". */
  toDecimalString(): string {
    const mu = this.minorUnit;
    const neg = this.amountMinor < 0n;
    const digits = (neg ? -this.amountMinor : this.amountMinor).toString().padStart(mu + 1, "0");
    const intPart = mu === 0 ? digits : digits.slice(0, -mu);
    const frac = mu === 0 ? "" : `.${digits.slice(-mu)}`;
    return `${neg ? "-" : ""}${intPart}${frac}`;
  }

  /**
   * Locale-aware display. Uses Intl with the exact decimal string, so no
   * float conversion happens. Arabic follows the UAE CLDR default (Western
   * digits, Arabic currency symbol); `arabicDigits` opts into ٠-٩.
   */
  format(locale: "ar" | "en", options: { arabicDigits?: boolean } = {}): string {
    const tag = locale === "ar" ? (options.arabicDigits ? "ar-AE-u-nu-arab" : "ar-AE") : "en-AE";
    const fmt = new Intl.NumberFormat(tag, {
      style: "currency",
      currency: this.currency,
      minimumFractionDigits: this.minorUnit,
      maximumFractionDigits: this.minorUnit,
    });
    return fmt.format(this.toDecimalString() as Intl.StringNumericLiteral);
  }

  toJSON(): MoneyJSON {
    return { amountMinor: this.amountMinor.toString(), currency: this.currency };
  }

  toString(): string {
    return `${this.toDecimalString()} ${this.currency}`;
  }
}

export { CURRENCIES };
