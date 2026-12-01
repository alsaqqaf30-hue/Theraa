/**
 * Exact currency conversion using a decimal exchange rate (as stored in
 * exchange_rate_snapshots.rate). rate = units of `to` per 1 unit of `from`.
 */
import type { CurrencyCode } from "./currencies";
import { minorUnitOf } from "./currencies";
import { divideRounded, parseDecimal, pow10, type RoundingMode } from "./decimal";
import { Money } from "./money";

export class MissingExchangeRateError extends Error {
  constructor(from: string, to: string) {
    super(`No exchange rate available for ${from} -> ${to}`);
    this.name = "MissingExchangeRateError";
  }
}

function assertPositiveRate(rate: string) {
  const { coefficient } = parseDecimal(rate);
  if (coefficient <= 0n) throw new RangeError("Exchange rate must be positive");
  return parseDecimal(rate);
}

/** Convert `money` into `to` by multiplying by `rate` (to per from). */
export function convert(money: Money, to: CurrencyCode, rate: string, rounding: RoundingMode = "HALF_EVEN"): Money {
  if (money.currency === to) return money;
  const { coefficient, scale } = assertPositiveRate(rate);
  const muFrom = minorUnitOf(money.currency);
  const muTo = minorUnitOf(to);
  // targetMinor = amountMinor / 10^muFrom * (coef / 10^scale) * 10^muTo
  const numerator = money.amountMinor * coefficient * pow10(muTo);
  const denominator = pow10(scale + muFrom);
  return Money.ofMinor(divideRounded(numerator, denominator, rounding), to);
}

/** Convert using a snapshot quoted the other way round (from per to), i.e. divide by the rate. */
export function convertInverse(
  money: Money,
  to: CurrencyCode,
  rateFromPerTo: string,
  rounding: RoundingMode = "HALF_EVEN",
): Money {
  if (money.currency === to) return money;
  const { coefficient, scale } = assertPositiveRate(rateFromPerTo);
  const muFrom = minorUnitOf(money.currency);
  const muTo = minorUnitOf(to);
  // targetMinor = amountMinor / 10^muFrom / (coef / 10^scale) * 10^muTo
  const numerator = money.amountMinor * pow10(scale + muTo);
  const denominator = coefficient * pow10(muFrom);
  return Money.ofMinor(divideRounded(numerator, denominator, rounding), to);
}
