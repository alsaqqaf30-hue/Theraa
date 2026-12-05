/**
 * Budget progress for one category and month (M12-F08). Pure, exact BigInt
 * arithmetic on minor units of the workspace base currency.
 *
 * - remaining = budget - spent while within the budget
 * - overBy    = spent - budget once spending passes the budget; remaining is
 *               then 0 and the UI shows "over by" instead of a misleading zero
 * - percent   = utilisation in whole percent, rounded down (125% for 125/100)
 */
export interface BudgetStatus {
  budgetMinor: bigint;
  spentMinor: bigint;
  remainingMinor: bigint;
  overByMinor: bigint;
  state: "within" | "exact" | "over";
  percentUsed: number;
}

export function budgetStatus(budgetMinor: bigint, spentMinor: bigint): BudgetStatus {
  if (typeof budgetMinor !== "bigint" || typeof spentMinor !== "bigint") {
    throw new TypeError("budgetStatus requires bigint minor units");
  }
  if (budgetMinor <= 0n) throw new RangeError("budget must be positive");
  const diff = budgetMinor - spentMinor;
  const state = diff > 0n ? "within" : diff === 0n ? "exact" : "over";
  const used = spentMinor > 0n ? spentMinor : 0n;
  return {
    budgetMinor,
    spentMinor,
    remainingMinor: diff > 0n ? diff : 0n,
    overByMinor: diff < 0n ? -diff : 0n,
    state,
    percentUsed: Number((used * 100n) / budgetMinor),
  };
}

/** "2026-12" → "2026-12-01" (first day, the stored form). Throws on bad input. */
export function monthToDate(month: string): string {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) throw new RangeError(`Invalid month: ${month}`);
  return `${m[1]}-${m[2]}-01`;
}

/** First day of the following month, for half-open [start, next) ranges. */
export function nextMonthDate(month: string): string {
  const [y, mo] = monthToDate(month).split("-").map(Number);
  const ny = mo === 12 ? y + 1 : y;
  const nm = mo === 12 ? 1 : mo + 1;
  return `${ny}-${String(nm).padStart(2, "0")}-01`;
}

/** Current calendar month ("YYYY-MM") in an IANA timezone. */
export function currentMonthIn(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(now);
  const y = parts.find((p) => p.type === "year")!.value;
  const m = parts.find((p) => p.type === "month")!.value;
  return `${y}-${m}`;
}
