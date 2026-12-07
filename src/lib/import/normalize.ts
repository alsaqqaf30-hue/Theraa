/**
 * Statement value normalisation (M07-F07). Pure.
 * Arabic-Indic and Persian digits, Arabic separators (٫ ٬), currency words and
 * symbols, parentheses / trailing minus / CR-DR markers, and locale dates.
 */
const AR = "٠١٢٣٤٥٦٧٨٩";
const FA = "۰۱۲۳۴۵۶۷۸۹";

export function westernDigits(s: string) {
  let out = "";
  for (const ch of s) {
    const a = AR.indexOf(ch);
    const f = FA.indexOf(ch);
    out += a >= 0 ? String(a) : f >= 0 ? String(f) : ch;
  }
  return out.replace(/٫/g, ".").replace(/٬/g, ",");
}

export type DateFormat = "YMD" | "DMY" | "MDY";

/** A signed decimal string ("-12.50") or null when the cell has no amount. */
export function parseAmount(raw: string): string | null {
  let s = westernDigits(raw ?? "").trim();
  if (!s || s === "-") return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (/(^|[\s\d])(DR|Dr|dr)(\s|$)/.test(s) || s.includes("مدين")) neg = true;
  s = s.replace(/[A-Za-z\u0600-\u06FF$€£¥]+\.?/g, "").trim();
  if (s.endsWith("-")) {
    neg = !neg;
    s = s.slice(0, -1);
  }
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  }
  if (s.startsWith("+")) s = s.slice(1);
  s = s.replace(/\s/g, "");
  // 1.234,56 (European) vs 1,234.56
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(",", ".");
  else s = s.replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  if (/^0+(\.0+)?$/.test(s)) return "0";
  return neg ? `-${s}` : s;
}

function valid(y: number, m: number, d: number) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  يناير: 1, فبراير: 2, مارس: 3, أبريل: 4, ابريل: 4, مايو: 5, يونيو: 6, يوليو: 7, أغسطس: 8, اغسطس: 8, سبتمبر: 9, أكتوبر: 10, اكتوبر: 10, نوفمبر: 11, ديسمبر: 12,
};

/** Parts of a date cell: either already unambiguous (ISO / month name) or two small numbers and a year. */
export function dateParts(raw: string): { iso: string } | { a: number; b: number; y: number } | null {
  const s = westernDigits(raw ?? "").trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?$/i, "");
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) {
    const iso = valid(+m[1], +m[2], +m[3]);
    return iso ? { iso } : null;
  }
  m = /^(\d{1,2})[-/. ]([A-Za-z؀-ۿ]+)\.?[-/. ](\d{2,4})$/.exec(s);
  if (m && MONTHS[m[2].toLowerCase()]) {
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    const iso = valid(y, MONTHS[m[2].toLowerCase()], +m[1]);
    return iso ? { iso } : null;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(s);
  if (m) return { a: +m[1], b: +m[2], y: +m[3] < 100 ? 2000 + +m[3] : +m[3] };
  return null;
}

export function parseDate(raw: string, format: DateFormat | null): string | null {
  const p = dateParts(raw);
  if (!p) return null;
  if ("iso" in p) return p.iso;
  if (format === "MDY") return valid(p.y, p.a, p.b);
  if (format === "DMY" || format === null) return valid(p.y, p.b, p.a);
  return null;
}

/**
 * Which of DMY / MDY fit every date cell. If both fit and some cell is ambiguous
 * (both parts ≤ 12, e.g. 03/04), the user must choose; the original text is kept.
 */
export function dateFormatOptions(cells: string[]): { formats: DateFormat[]; ambiguous: boolean } {
  const parts = cells.map(dateParts).filter((x): x is { a: number; b: number; y: number } => !!x && !("iso" in x));
  if (!parts.length) return { formats: ["YMD"], ambiguous: false };
  const dmy = parts.every((p) => valid(p.y, p.b, p.a));
  const mdy = parts.every((p) => valid(p.y, p.a, p.b));
  const formats: DateFormat[] = [...(dmy ? (["DMY"] as const) : []), ...(mdy ? (["MDY"] as const) : [])];
  return { formats, ambiguous: dmy && mdy };
}

/** Header synonyms for layout detection (M07-F05). */
export const HEADER_HINTS: Record<string, RegExp> = {
  date: /^(transaction\s*date|posting\s*date|txn\s*date|date|تاريخ\s*العملية|تاريخ\s*الحركة|التاريخ|تاريخ)$/i,
  valueDate: /^(value\s*date|تاريخ\s*القيمة|تاريخ\s*الاستحقاق)$/i,
  description: /^(description|details|narration|particulars|transaction\s*details|merchant|البيان|الوصف|التفاصيل|تفاصيل\s*العملية)$/i,
  debit: /^(debit|withdrawal|withdrawals|money\s*out|paid\s*out|مدين|سحب|سحوبات|المدين)$/i,
  credit: /^(credit|deposit|deposits|money\s*in|paid\s*in|دائن|إيداع|ايداع|إيداعات|الدائن)$/i,
  amount: /^(amount|transaction\s*amount|المبلغ|القيمة|مبلغ)$/i,
  balance: /^(balance|running\s*balance|الرصيد|رصيد)$/i,
  reference: /^(reference|ref|ref\.?\s*no|cheque\s*no|المرجع|رقم\s*المرجع|مرجع)$/i,
};
