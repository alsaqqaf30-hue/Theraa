/**
 * Bank alert reading (M08). Pure: text in, fields out. Nothing here stores or logs text.
 *
 *  splitMessages   one paste (or one screenshot transcription) → distinct alerts (M08-F07)
 *  redact          OTP codes, full card/account/IBAN numbers and balances are removed before
 *                  anything is stored or sent anywhere (M08-F09)
 *  readAlert       amount, currency, merchant, last four digits, date, reference, kind, and a
 *                  confidence cue per field. A field that is not in the text stays null:
 *                  nothing is guessed (M08-F04/F05).
 */
import { westernDigits } from "@/lib/import/normalize";

export type AlertKind = "purchase" | "refund" | "deposit" | "transfer_in" | "transfer_out" | "withdrawal" | "otp" | "balance" | "unknown";
export type Confidence = "high" | "medium" | "low";

export interface AlertFields {
  kind: AlertKind;
  amount: string | null;
  currency: string | null;
  merchant: string | null;
  last4: string | null;
  date: string | null;
  reference: string | null;
  confidence: { amount: Confidence | null; date: Confidence | null; merchant: Confidence | null };
  /** True when the alert is not a money movement (OTP, balance-only, promotional). */
  noTransaction: boolean;
}

const CUR: [RegExp, string][] = [
  [/^(AED|د\.?\s?إ|درهم(?:ا|اً)?|dhs?)$/i, "AED"],
  [/^(SAR|ر\.?\s?س|ريال(?:\s*سعودي)?)$/i, "SAR"],
  [/^(QAR|ريال\s*قطري)$/i, "QAR"],
  [/^(KWD|دينار\s*كويتي)$/i, "KWD"],
  [/^(BHD|دينار\s*بحريني)$/i, "BHD"],
  [/^(OMR|ريال\s*عماني)$/i, "OMR"],
  [/^(EGP|جنيه)$/i, "EGP"],
  [/^(USD|US\$|دولار)$/i, "USD"],
  [/^(EUR|€|يورو)$/i, "EUR"],
  [/^(GBP|£)$/i, "GBP"],
];
const CODE = "AED|SAR|QAR|KWD|BHD|OMR|EGP|USD|EUR|GBP|INR|PKR|JOD|JPY";
const CUR_WORD = `(?:${CODE}|د\\.?\\s?إ|درهم(?:ا|اً)?|ريال(?:\\s*(?:سعودي|قطري|عماني))?|دينار(?:\\s*(?:كويتي|بحريني))?|دولار|يورو|جنيه|Dhs?|US\\$|€|£)`;
const NUM = "\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?";
const AMOUNT_RE = new RegExp(`(${CUR_WORD})\\s*(${NUM})|(${NUM})\\s*(${CUR_WORD})`, "gi");

const OTP = /\b(OTP|one[\s-]?time\s*(pass(word|code)?|pin)|verification\s*code|passcode|activation\s*code)\b|رمز\s*(التحقق|التفعيل|المرور)|كلمة\s*(السر|المرور)\s*(المؤقتة|لمرة)|الرمز\s*السري\s*لمرة/i;
const BALANCE = /\b(avl\.?|available|avail\.?|current|ledger)\s*(cr\.?\s*)?(bal(ance)?|limit)\b|\bbal(ance)?\s*(is|:)|الرصيد\s*(المتاح|الحالي|المتوفر)|رصيدك/i;
const REFUND = /\b(refund(ed)?|reversal|reversed|chargeback|returned)\b|استرداد|مسترد|مسترجع|إرجاع|عكس\s*العملية/i;
const DEPOSIT = /\b(credited|deposited|deposit|salary|received|cash\s*deposit)\b|إيداع|أودع|تم\s*إضافة|أضيف|إضافة\s*مبلغ|راتب|استلام/i;
const TRANSFER = /\b(transfer(red)?|remittance|IPI|instant\s*payment)\b|تحويل|حوالة|حوّل/i;
const WITHDRAW = /\b(ATM|cash\s*withdrawal|withdrawn|withdrawal)\b|سحب\s*(نقدي)?|صراف/i;
const PURCHASE = /\b(purchase|spent|debited|paid|payment|POS|txn|transaction|used\s*(at|for))\b|شراء|مشتريات|خصم|سداد|دفع|عملية/i;
const PROMO = /\b(offer|win|cashback\s*offer|apply\s*now|limited\s*time|click)\b|عرض|اربح|تمويل\s*فوري/i;

/** One alert per blank-line block; inside a block, a new alert starts where a new opening phrase follows an amount. */
export function splitMessages(text: string): string[] {
  const blocks = westernDigits(text ?? "")
    .replace(/\r/g, "")
    .split(/\n\s*\n+/)
    .map((b) => b.trim())
    .filter(Boolean);
  const out: string[] = [];
  const start = /^(dear\s|your\s|purchase|a\s+(purchase|transaction)|transaction|txn|card\s|عزيزي|عميلنا|تم\s|عملية|شراء|خصم|إيداع|حوالة|سحب)/i;
  for (const b of blocks) {
    const lines = b.split("\n").map((l) => l.trim()).filter(Boolean);
    let cur: string[] = [];
    for (const l of lines) {
      const hasAmount = new RegExp(AMOUNT_RE.source, "i").test(cur.join(" "));
      if (cur.length && start.test(l) && hasAmount) {
        out.push(cur.join(" "));
        cur = [];
      }
      cur.push(l);
    }
    if (cur.length) out.push(cur.join(" "));
  }
  return out.slice(0, 20);
}

/** Removes OTP codes, full identifiers and balances. The result is safe to store and to show. */
export function redact(text: string): string {
  let s = westernDigits(text ?? "");
  // OTP codes: digits near an OTP phrase.
  if (OTP.test(s)) s = s.replace(/\b\d{4,8}\b/g, "[OTP]");
  // IBANs and long numbers (cards, accounts) → keep the last four.
  s = s.replace(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?\b/g, (m) => `••••${m.replace(/\s/g, "").slice(-4)}`);
  s = s.replace(/\b(?:\d[\s-]?){9,19}\b/g, (m) => `••••${m.replace(/\D/g, "").slice(-4)}`);
  s = s.replace(/[xX*•]{2,}[\s-]?(\d{4})\b/g, "••••$1");
  // Balances: the first amount within 60 characters after a balance/limit phrase.
  const phrase = new RegExp(BALANCE.source, "gi");
  let out = "";
  let pos = 0;
  for (const m of s.matchAll(phrase)) {
    const from = m.index! + m[0].length;
    if (from < pos) continue;
    const tail = s.slice(from, from + 60);
    const amt = new RegExp(`(?:(?:${CUR_WORD})\\s*)?(?:${NUM})(?:\\s*(?:${CUR_WORD}))?`, "i").exec(tail.replace(/••••\d{4}/g, (x) => " ".repeat(x.length)));
    if (!amt) continue;
    out += s.slice(pos, from + amt.index) + "[balance]";
    pos = from + amt.index + amt[0].length;
  }
  s = out + s.slice(pos);
  return s.replace(/\s+/g, " ").trim().slice(0, 400);
}

function currencyOf(word: string): string | null {
  const w = word.trim();
  if (new RegExp(`^(${CODE})$`, "i").test(w)) return w.toUpperCase();
  for (const [re, c] of CUR) if (re.test(w)) return c;
  if (/^dhs?$/i.test(w)) return "AED";
  return null;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function isoDate(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function readDate(s: string): { date: string; confidence: Confidence } | null {
  let m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(s);
  if (m) {
    const d = isoDate(+m[1], +m[2], +m[3]);
    if (d) return { date: d, confidence: "high" };
  }
  m = /\b(\d{1,2})[-\s/]?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[-\s/,]*(\d{2,4})\b/i.exec(s);
  if (m) {
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    const d = isoDate(y, MONTHS[m[2].toLowerCase()], +m[1]);
    if (d) return { date: d, confidence: "high" };
  }
  // UAE/GCC banks write day first. A day ≤ 12 could still be a month: medium confidence.
  m = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/.exec(s);
  if (m) {
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    const d = isoDate(y, +m[2], +m[1]);
    if (d) return { date: d, confidence: +m[1] > 12 || +m[1] === +m[2] ? "high" : "medium" };
  }
  return null;
}

function readMerchant(s: string): { merchant: string; confidence: Confidence } | null {
  const stop = "(?=\\s+(?:on|at|using|with|via|ref|for|avl|available|bal|card)\\b|\\s+(?:في|على|بتاريخ|بطاقة|رصيد|الرصيد|المرجع)(?:\\s|$)|[.,;]|\\s+\\d{1,2}[/.-]|$)";
  const pats = [
    new RegExp(`\\b(?:at|@)\\s+([A-Za-z0-9&'.*\\- ]{2,40}?)${stop}`, "i"),
    new RegExp(`\\b(?:from|to)\\s+([A-Za-z0-9&'.*\\- ]{2,40}?)${stop}`, "i"),
    new RegExp(`(?:لدى|عند|لصالح)\\s+([\\u0600-\\u06FFA-Za-z0-9&'.*\\- ]{2,40}?)${stop}`, "i"),
    new RegExp(`(?:من|إلى|الى)\\s+([\\u0600-\\u06FFA-Za-z0-9&'.*\\- ]{2,40}?)${stop}`, "i"),
  ];
  for (const [i, re] of pats.entries()) {
    const m = re.exec(s);
    if (m) {
      const v = m[1].trim().replace(/\s+/g, " ");
      if (v && !/^(your|the|card|account)\b/i.test(v) && !/^(حساب|بطاق)/.test(v) && !/^\d+$/.test(v)) return { merchant: v.slice(0, 60), confidence: i === 0 || i === 2 ? "high" : "medium" };
    }
  }
  return null;
}

export function readAlert(message: string): AlertFields {
  const s = westernDigits(message ?? "").replace(/\s+/g, " ").trim();
  const empty = { amount: null, date: null, merchant: null };
  if (OTP.test(s)) return { kind: "otp", amount: null, currency: null, merchant: null, last4: null, date: null, reference: null, confidence: empty, noTransaction: true };

  // Amounts: skip the one that follows a balance phrase.
  const all: { amount: string; currency: string | null; index: number; balance: boolean }[] = [];
  for (const m of s.matchAll(new RegExp(AMOUNT_RE.source, "gi"))) {
    const cur = currencyOf(m[1] ?? m[4] ?? "");
    const amt = (m[2] ?? m[3]).replace(/,/g, "");
    const before = s.slice(Math.max(0, m.index! - 30), m.index!);
    all.push({ amount: amt, currency: cur, index: m.index!, balance: BALANCE.test(before) });
  }
  const moves = all.filter((a) => !a.balance && Number(a.amount) > 0);
  const hasVerb = REFUND.test(s) || DEPOSIT.test(s) || TRANSFER.test(s) || WITHDRAW.test(s) || PURCHASE.test(s);
  if (!moves.length || !hasVerb) {
    const kind: AlertKind = all.some((a) => a.balance) || BALANCE.test(s) ? "balance" : "unknown";
    return { kind, amount: null, currency: null, merchant: null, last4: lastFour(s), date: readDate(s)?.date ?? null, reference: readRef(s), confidence: empty, noTransaction: true };
  }
  if (PROMO.test(s) && !/\b(debited|credited|spent|purchase)\b|تم\s*(خصم|إيداع|شراء)/i.test(s)) {
    return { kind: "unknown", amount: null, currency: null, merchant: null, last4: null, date: null, reference: null, confidence: empty, noTransaction: true };
  }
  const first = moves[0];
  const amountConfidence: Confidence = moves.length === 1 ? (first.currency ? "high" : "medium") : "low";

  let kind: AlertKind;
  if (REFUND.test(s)) kind = "refund";
  else if (WITHDRAW.test(s)) kind = "withdrawal";
  else if (TRANSFER.test(s)) kind = /\b(received|credited|incoming|from)\b|وارد|استلام|إيداع|أضيف/i.test(s) ? "transfer_in" : "transfer_out";
  else if (DEPOSIT.test(s) && !/\b(debited|spent|purchase)\b|خصم|شراء/i.test(s)) kind = "deposit";
  else kind = "purchase";

  const date = readDate(s);
  const merchant = kind === "purchase" || kind === "refund" ? readMerchant(s) : null;
  return {
    kind,
    amount: first.amount,
    currency: first.currency,
    merchant: merchant?.merchant ?? null,
    last4: lastFour(s),
    date: date?.date ?? null,
    reference: readRef(s),
    confidence: { amount: amountConfidence, date: date?.confidence ?? null, merchant: merchant?.confidence ?? null },
    noTransaction: false,
  };
}

function lastFour(s: string): string | null {
  const m =
    /(?:ending(?:\s*(?:with|in))?|ends\s*with|[xX*•]{2,}[\s-]?|card\s*no\.?\s*\S*?|a\/c\s*\S*?|acct?\.?\s*\S*?|المنتهية\s*(?:بـ|ب|بالرقم)?|المنتهي\s*(?:بـ|ب)?|رقم\s*\S*?)\s*(\d{4})\b/i.exec(s);
  return m ? m[1] : null;
}

function readRef(s: string): string | null {
  const m = /(?:ref(?:erence)?\.?\s*(?:no\.?|#|:)?|auth(?:\s*code)?\s*:?|المرجع|رقم\s*المرجع|مرجع)\s*[:#]?\s*([A-Za-z0-9-]{4,24})/i.exec(s);
  return m ? m[1] : null;
}

/** A transcribed photo that reads like bank alerts (not a shop receipt): routed to the bank-message reader (M11-F10). */
export function looksLikeBankAlert(text: string): boolean {
  const s = westernDigits(text ?? "");
  const receipt = /\b(sub\s*total|total|vat|tax\s*invoice|qty|cashier|change\s*due)\b|الإجمالي|الاجمالي|المجموع|ضريبة\s*القيمة|فاتورة\s*ضريبية|الكمية/i.test(s);
  const bank = OTP.test(s) || BALANCE.test(s) || /(x{2,}|\*{2,}|•{2,})\s?\d{3,4}|ending\s*(with\s*)?\d{4}|\b(debited|credited)\b|تم\s*(خصم|إيداع|شراء|سحب)|بطاقتك|بطاقة\s*رقم|حسابك/i.test(s);
  return bank && !receipt;
}
