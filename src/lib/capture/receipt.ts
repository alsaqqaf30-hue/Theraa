/**
 * Receipt reading (M09). Pure: receipt TEXT in (typed/pasted e-receipt, or a vision model's word-for-word
 * transcription of a photo/PDF), fields out. Nothing is guessed: a value that is not printed stays null.
 *
 *  merchant / date / reference           (F03)
 *  subtotal, VAT, tip, discount, total     (F04) — gross = subtotal + VAT + tip − discount when no total is printed
 *  line items with quantity and price      (F05) — their sum is checked against the subtotal/total
 *  category hint from merchant words       (F06, the service adds the user's own history first)
 */
import { westernDigits } from "@/lib/import/normalize";

export interface ReceiptItem {
  description: string;
  quantity: string | null;
  unitPrice: string | null;
  amount: string;
}

export interface ReceiptFields {
  merchant: string | null;
  date: string | null;
  reference: string | null;
  currency: string | null;
  subtotal: string | null;
  vat: string | null;
  tip: string | null;
  discount: string | null;
  total: string | null;
  /** Total used for the expense: the printed total, or the computed gross when none is printed. */
  gross: string | null;
  items: ReceiptItem[];
  checks: { totalsOk: boolean | null; itemsOk: boolean | null; computedGross: string | null; itemsSum: string | null; notes: string[] };
  categoryHint: string | null;
}

const NUM = "-?\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,3})?|-?\\d+(?:\\.\\d{1,3})?";
const CUR = /\b(AED|SAR|QAR|KWD|BHD|OMR|EGP|USD|EUR|GBP|JOD|INR|PKR)\b|د\.?\s?إ|درهم|ريال|دينار/i;
const CUR_MAP: [RegExp, string][] = [[/د\.?\s?إ|درهم/, "AED"], [/ريال/, "SAR"], [/دينار/, "KWD"]];

const L = {
  subtotal: /^(sub[\s-]?total|net\s*amount|total\s*before\s*(vat|tax)|amount\s*excl(uding)?\.?\s*(vat|tax)|المجموع\s*الفرعي|الإجمالي\s*قبل\s*الضريبة|المبلغ\s*قبل\s*الضريبة)/i,
  vat: /^(vat|tax(?!\s*(invoice|registration|no|number|id))|gst|ضريبة\s*القيمة\s*المضافة|الضريبة|ضريبة)/i,
  tip: /^(tip|gratuity|service\s*charge|بقشيش|إكرامية|رسوم\s*الخدمة)/i,
  discount: /^(discount|promo|coupon|savings|خصم|الخصم|تخفيض)/i,
  total: /^(grand\s*total|total\s*(amount|due|incl(uding)?\.?\s*(vat|tax))?|amount\s*(due|paid)|net\s*payable|balance\s*due|الإجمالي|المجموع|الإجمالي\s*شامل\s*الضريبة|المبلغ\s*الإجمالي|المطلوب)/i,
  skip: /^(cash|change|card|visa|mastercard|paid\s*by|tendered|rounding|نقدا|نقداً|الباقي|المدفوع|بطاقة)/i,
  date: /\b(\d{4})-(\d{2})-(\d{2})\b|\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b|\b(\d{1,2})[\s-](jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s-,]*(\d{2,4})\b/i,
  ref: /(?:receipt|invoice|bill|order|txn|transaction|tax\s*invoice)\s*(?:no\.?|number|#|id)?\s*[:#]?\s*([A-Za-z0-9-]{3,24})|(?:رقم\s*(?:الفاتورة|الإيصال|الطلب)|فاتورة\s*رقم)\s*[:#]?\s*([A-Za-z0-9-]{3,24})/i,
};

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function iso(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
}

// Minor-unit arithmetic on 3-decimal fixed point (covers KWD/BHD/OMR) to avoid float error.
const toMilli = (s: string) => {
  const neg = s.startsWith("-");
  const [i, f = ""] = s.replace(/^-/, "").split(".");
  const v = BigInt(i) * 1000n + BigInt((f + "000").slice(0, 3));
  return neg ? -v : v;
};
const fromMilli = (v: bigint) => {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const f = (a % 1000n).toString().padStart(3, "0").replace(/0$/, "");
  return `${neg ? "-" : ""}${a / 1000n}.${f.length < 2 ? f.padEnd(2, "0") : f}`;
};
const clean = (s: string) => s.replace(/,/g, "");

/** Last number on a line (receipts put the amount at the end). */
function lastAmount(line: string): string | null {
  const all = [...line.matchAll(new RegExp(NUM, "g"))].map((m) => m[0]);
  const v = all.at(-1);
  return v ? clean(v) : null;
}

const HINTS: [RegExp, string][] = [
  [/carrefour|lulu|spinneys|waitrose|choithrams|union\s*coop|supermarket|hypermarket|grocery|بقالة|سوبر\s*ماركت|هايبر|تعاونية|كارفور|لولو/i, "groceries"],
  [/restaurant|cafe|café|coffee|starbucks|costa|mcdonald|kfc|burger|pizza|shawarma|bakery|مطعم|مقهى|كافيه|قهوة|مخبز|شاورما/i, "dining"],
  [/pharmacy|clinic|hospital|medical|aster|boots|صيدلية|عيادة|مستشفى/i, "health"],
  [/adnoc|enoc|eppco|petrol|fuel|parking|salik|taxi|careem|uber|وقود|بترول|مواقف|سالك|تاكسي/i, "transport"],
  [/dewa|sewa|addc|etisalat|\bdu\b|electricity|water|internet|كهرباء|ماء|اتصالات/i, "utilities"],
  [/cinema|vox|reel|theme\s*park|سينما|ملاهي/i, "entertainment"],
  [/hotel|airline|emirates|flydubai|air\s*arabia|booking|فندق|طيران/i, "travel"],
  [/school|university|course|book\s*store|مدرسة|جامعة|دورة|مكتبة/i, "education"],
  [/mall|fashion|zara|h&m|ikea|amazon|noon|electronics|sharaf|جرير|ملابس|إلكترونيات/i, "shopping"],
];

export function categoryHint(text: string): string | null {
  for (const [re, key] of HINTS) if (re.test(text)) return key;
  return null;
}

export function readReceipt(raw: string): ReceiptFields {
  const lines = westernDigits(raw ?? "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 300);
  const text = lines.join("\n");
  const notes: string[] = [];

  let currency: string | null = null;
  const cm = CUR.exec(text);
  if (cm) currency = cm[1] ? cm[1].toUpperCase() : (CUR_MAP.find(([re]) => re.test(cm[0]))?.[1] ?? null);

  let date: string | null = null;
  for (const l of lines) {
    const m = L.date.exec(l);
    if (!m) continue;
    if (m[1]) date = iso(+m[1], +m[2], +m[3]);
    else if (m[4]) {
      const y = +m[6] < 100 ? 2000 + +m[6] : +m[6];
      date = iso(y, +m[5], +m[4]); // day first (GCC receipts)
      if (date && +m[4] <= 12 && +m[5] <= 12 && +m[4] !== +m[5]) notes.push("date_day_month_assumed");
    } else if (m[7]) {
      const y = +m[9] < 100 ? 2000 + +m[9] : +m[9];
      date = iso(y, MONTHS[m[8].toLowerCase()], +m[7]);
    }
    if (date) break;
  }
  let reference: string | null = null;
  for (const l of lines) {
    const rm = L.ref.exec(l);
    const v = rm ? (rm[1] ?? rm[2]) : null;
    if (v && /\d/.test(v)) {
      reference = v;
      break;
    }
  }

  // Merchant: the first line that is not a number, date, address noise or a heading word.
  const merchant =
    lines.find((l) => /[A-Za-z؀-ۿ]{2,}/.test(l) && !L.date.test(l) && !/^(tax\s*invoice|receipt|invoice|فاتورة|إيصال|فاتورة\s*ضريبية|welcome|tel|phone|trn|الرقم\s*الضريبي|هاتف)/i.test(l) && !/^\+?\d[\d\s-]{6,}$/.test(l))?.slice(0, 80) ?? null;

  const totals: Record<"subtotal" | "vat" | "tip" | "discount" | "total", string | null> = { subtotal: null, vat: null, tip: null, discount: null, total: null };
  const items: ReceiptItem[] = [];
  let inTotals = false;
  for (const l of lines) {
    const label = l.replace(/^[*\-–\s]+/, "");
    const amt = lastAmount(label.replace(/\b\d{1,2}(\.\d+)?\s*%/g, ""));
    if (L.subtotal.test(label)) {
      inTotals = true;
      totals.subtotal ??= amt;
      continue;
    }
    if (L.tip.test(label)) {
      inTotals = true;
      totals.tip ??= amt;
      continue;
    }
    if (L.discount.test(label)) {
      inTotals = true;
      if (amt) totals.discount ??= amt.replace(/^-/, "");
      continue;
    }
    if (L.vat.test(label) && !/(trn|registration|رقم)/i.test(label)) {
      inTotals = true;
      totals.vat ??= amt;
      continue;
    }
    if (L.total.test(label) && !/items?|qty|عدد/i.test(label)) {
      inTotals = true;
      totals.total ??= amt;
      continue;
    }
    if (inTotals || L.skip.test(label) || L.date.test(label) || L.ref.test(label) || !amt || label === merchant) continue;
    // Item: "2 x Coffee 15.00 30.00", "Coffee x2 30.00", "Coffee 2 @ 15.00 30.00", or "Coffee 12.50".
    const m =
      /^(\d+(?:\.\d+)?)\s*[xX×]\s*(.+?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/.exec(clean(label)) ??
      null;
    if (m) {
      items.push({ description: m[2].slice(0, 80), quantity: m[1], unitPrice: m[3], amount: m[4] });
      continue;
    }
    const m2 = /^(.+?)\s+(\d+(?:\.\d+)?)\s*(?:@|[xX×])\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/.exec(clean(label));
    if (m2) {
      items.push({ description: m2[1].slice(0, 80), quantity: m2[2], unitPrice: m2[3], amount: m2[4] });
      continue;
    }
    const m3 = /^([^\d].*?)\s+(-?\d+(?:\.\d{1,3}))$/.exec(clean(label));
    if (m3 && /[A-Za-z؀-ۿ]/.test(m3[1])) items.push({ description: m3[1].replace(/\s*(AED|SAR|درهم)$/i, "").slice(0, 80), quantity: null, unitPrice: null, amount: m3[2] });
  }

  // F04: gross = subtotal + VAT + tip − discount; the printed total wins and is checked against it.
  let computed: bigint | null = null;
  if (totals.subtotal) computed = toMilli(totals.subtotal) + (totals.vat ? toMilli(totals.vat) : 0n) + (totals.tip ? toMilli(totals.tip) : 0n) - (totals.discount ? toMilli(totals.discount) : 0n);
  let totalsOk: boolean | null = null;
  if (computed !== null && totals.total) {
    const d = toMilli(totals.total) - computed;
    totalsOk = d >= -10n && d <= 10n; // 0.01 rounding
    if (!totalsOk) notes.push("totals_mismatch");
  }
  const gross = totals.total ?? (computed !== null ? fromMilli(computed) : null);
  if (!gross) notes.push("no_total");

  // F05: items vs subtotal (or total when there is no subtotal line).
  let itemsSum: bigint | null = null;
  let itemsOk: boolean | null = null;
  if (items.length) {
    itemsSum = items.reduce((a, i) => a + toMilli(i.amount), 0n);
    for (const i of items) {
      if (i.quantity && i.unitPrice) {
        const q = toMilli(i.quantity);
        const expect = (q * toMilli(i.unitPrice)) / 1000n;
        if (expect - toMilli(i.amount) > 10n || toMilli(i.amount) - expect > 10n) notes.push(`item_math:${i.description}`);
      }
    }
    const ref = totals.subtotal ? toMilli(totals.subtotal) : gross ? toMilli(gross) - (totals.vat ? toMilli(totals.vat) : 0n) - (totals.tip ? toMilli(totals.tip) : 0n) + (totals.discount ? toMilli(totals.discount) : 0n) : null;
    if (ref !== null) {
      const d = ref - itemsSum;
      itemsOk = d >= -10n && d <= 10n;
      if (!itemsOk) notes.push("items_mismatch");
    }
  }

  return {
    merchant,
    date,
    reference,
    currency,
    ...totals,
    gross: gross ? fromMilli(toMilli(gross)) : null,
    items: items.slice(0, 50),
    checks: { totalsOk, itemsOk, computedGross: computed !== null ? fromMilli(computed) : null, itemsSum: itemsSum !== null ? fromMilli(itemsSum) : null, notes },
    categoryHint: categoryHint(`${merchant ?? ""}\n${items.map((i) => i.description).join(" ")}`),
  };
}
