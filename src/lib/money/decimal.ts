/**
 * Exact decimal helpers on BigInt. No floating point is used anywhere here.
 */

export type RoundingMode = "HALF_EVEN" | "HALF_UP" | "TRUNCATE";

export class DecimalFormatError extends Error {
  constructor(input: string) {
    super(`Not a valid decimal number: "${input}"`);
    this.name = "DecimalFormatError";
  }
}

const ARABIC_INDIC = "٠١٢٣٤٥٦٧٨٩";
const EASTERN_ARABIC_INDIC = "۰۱۲۳۴۵۶۷۸۹";

/**
 * Normalises user-typed numbers: Arabic-Indic digits, the Arabic decimal
 * separator (٫), and strips grouping separators (`,`, `٬`, spaces). The
 * ASCII comma is treated as grouping only, never as a decimal separator.
 */
export function normalizeDecimalInput(input: string): string {
  let out = "";
  for (const ch of input.trim()) {
    const a = ARABIC_INDIC.indexOf(ch);
    const e = EASTERN_ARABIC_INDIC.indexOf(ch);
    if (a >= 0) out += String(a);
    else if (e >= 0) out += String(e);
    else if (ch === "٫") out += ".";
    else if (ch === "," || ch === "٬" || ch === " " || ch === " " || ch === " ") continue;
    else if (ch === "−") out += "-";
    else out += ch;
  }
  return out;
}

export interface ParsedDecimal {
  /** value = coefficient / 10^scale */
  coefficient: bigint;
  scale: number;
}

const DECIMAL_RE = /^([+-])?(\d+)(?:\.(\d+))?$/;

export function parseDecimal(input: string): ParsedDecimal {
  const normalized = normalizeDecimalInput(input);
  const m = DECIMAL_RE.exec(normalized);
  if (!m) throw new DecimalFormatError(input);
  const [, sign, intPart, fracPart = ""] = m;
  const digits = BigInt(intPart + fracPart);
  return { coefficient: sign === "-" ? -digits : digits, scale: fracPart.length };
}

export function pow10(n: number): bigint {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`pow10 exponent must be a non-negative integer, got ${n}`);
  return 10n ** BigInt(n);
}

/** Integer division of n / d with the given rounding mode. d must be non-zero. */
export function divideRounded(n: bigint, d: bigint, mode: RoundingMode): bigint {
  if (d === 0n) throw new RangeError("Division by zero");
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const q = n / d; // truncates toward zero
  const r = n % d; // same sign as n
  if (r === 0n || mode === "TRUNCATE") return q;
  const absR2 = (r < 0n ? -r : r) * 2n;
  const away = n < 0n ? q - 1n : q + 1n;
  if (absR2 > d) return away;
  if (absR2 < d) return q;
  // exactly half
  if (mode === "HALF_UP") return away; // half away from zero
  return q % 2n === 0n ? q : away; // HALF_EVEN (banker's rounding)
}
