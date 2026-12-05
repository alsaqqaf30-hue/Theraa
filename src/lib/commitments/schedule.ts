/**
 * Pure recurrence arithmetic for commitments (M14-F01/F08). Dates are plain
 * calendar dates (YYYY-MM-DD) in the workspace timezone; no clock is read.
 *
 * Month-end rule: a monthly commitment on day 31 (or a yearly one on 29 Feb)
 * either moves to the LAST DAY of a shorter month ("last_day") or SKIPS that
 * month ("skip").
 */
export type Frequency = "once" | "weekly" | "monthly" | "yearly";
export type MonthEndRule = "last_day" | "skip";

export interface Schedule {
  frequency: Frequency;
  interval: number;
  startDate: string;
  endDate?: string | null;
  monthEndRule: MonthEndRule;
}

const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based
const fmt = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const MAX = 400;

export function occurrencesBetween(s: Schedule, from: string, to: string): string[] {
  const out: string[] = [];
  const last = s.endDate && s.endDate < to ? s.endDate : to;
  if (last < from && s.frequency !== "once") return out;
  const [sy, sm, sd] = s.startDate.split("-").map(Number);
  const step = Math.max(1, Math.min(24, Math.trunc(s.interval || 1)));
  const push = (d: string) => {
    if (d >= s.startDate && d >= from && d <= last) out.push(d);
  };
  if (s.frequency === "once") {
    push(s.startDate);
    return out;
  }
  if (s.frequency === "weekly") {
    const start = Date.UTC(sy, sm - 1, sd);
    const fromMs = Date.UTC(...(from.split("-").map(Number).map((v, i) => (i === 1 ? v - 1 : v)) as [number, number, number]));
    const stepMs = 7 * step * 86_400_000;
    let k = Math.max(0, Math.floor((fromMs - start) / stepMs));
    for (let n = 0; n < MAX; n++, k++) {
      const d = new Date(start + k * stepMs).toISOString().slice(0, 10);
      if (d > last) break;
      push(d);
    }
    return out;
  }
  const monthsStep = s.frequency === "monthly" ? step : 12 * step;
  const [fy, fm] = from.split("-").map(Number);
  let k = Math.max(0, Math.floor(((fy - sy) * 12 + (fm - sm)) / monthsStep) - 1);
  for (let n = 0; n < MAX; n++, k++) {
    const idx = sm - 1 + k * monthsStep;
    const y = sy + Math.floor(idx / 12);
    const m = (idx % 12) + 1;
    if (fmt(y, m, 1) > last) break;
    const dim = daysIn(y, m);
    if (sd > dim) {
      if (s.monthEndRule === "skip") continue;
      push(fmt(y, m, dim));
    } else push(fmt(y, m, sd));
  }
  return out;
}
