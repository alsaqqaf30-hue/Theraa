/**
 * Deterministic expense/income extraction shared by EVERY capture channel:
 * typed text, the in-app microphone (after transcription), the in-app chat,
 * WhatsApp text/voice notes and the reminder call. No language model is used:
 * the same input always yields the same draft fields, and nothing here
 * computes balances or totals.
 *
 * The output is a PREVIEW. Every field can be edited by the user, missing
 * fields are listed explicitly, and nothing is saved by this module.
 */

export type CaptureKind = "expense" | "income";

export type AccountHint = "cash" | "card" | "bank";

export type ParseWarning =
  | "amount_from_words" // spoken number words: confirm 15 vs 50 etc.
  | "currency_assumed" // no currency said, workspace base currency used
  | "currency_ambiguous" // "riyal"/"dinar" without the country
  | "date_assumed" // no date said, today (workspace timezone) used
  | "workspace_mentioned"; // the text names a workspace kind; user must pick explicitly

export interface ParsedItem {
  kind: CaptureKind;
  /** Plain decimal string ("25", "150.5"), or null when no amount was found. */
  amount: string | null;
  currency: string | null;
  /** YYYY-MM-DD in the requested timezone. */
  date: string;
  /** Template system keys to try in order (e.g. housing_rent then office_rent). */
  categoryKeys: string[];
  accountHint: AccountHint | null;
  /** Raw words that may name an account ("ENBD", "محفظة"), matched server-side. */
  accountWords: string[];
  workspaceHint: "personal" | "business" | null;
  description: string;
  warnings: ParseWarning[];
}

export interface ParseOptions {
  /** IANA timezone used for "today"/"yesterday" (workspace timezone, default Asia/Dubai). */
  timeZone?: string;
  /** Currency used when none is spoken (workspace base currency). */
  defaultCurrency?: string;
  now?: Date;
}

export const MAX_CAPTURE_TEXT = 500;
export const MAX_ITEMS = 5;

// ---------------------------------------------------------------- normalise

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

/** Arabic letter normalisation for matching only (never shown to the user). */
export function norm(word: string): string {
  return word
    .toLowerCase()
    .replace(/[ً-ْٰـ]/g, "") // tashkeel + tatweel
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي");
}

function asciiDigits(text: string): string {
  let out = "";
  for (const ch of text) {
    const a = AR_DIGITS.indexOf(ch);
    const f = FA_DIGITS.indexOf(ch);
    out += a >= 0 ? String(a) : f >= 0 ? String(f) : ch === "٫" ? "." : ch;
  }
  return out;
}

/** Variants of a token with common Arabic clitics removed (و، ب، ل، ف، ال …). */
function variants(n: string): string[] {
  const out = new Set<string>([n]);
  const prefixes = ["وبال", "وال", "بال", "لل", "فال", "كال", "ال", "و", "ب", "ل", "ف"];
  for (const p of prefixes) if (n.startsWith(p) && n.length - p.length >= 2) out.add(n.slice(p.length));
  for (const v of [...out]) if (v.startsWith("ال") && v.length > 3) out.add(v.slice(2));
  return [...out];
}

// ------------------------------------------------------------- number words

const AR_UNITS: Record<string, number> = {
  واحد: 1, وحده: 1, واحده: 1, اثنين: 2, اثنان: 2, ثنين: 2, اثنتين: 2, ثلاث: 3, ثلاثه: 3, ثلث: 3, اربع: 4, اربعه: 4,
  خمس: 5, خمسه: 5, ست: 6, سته: 6, سبع: 7, سبعه: 7, ثمان: 8, ثمانيه: 8, ثماني: 8, ثمن: 8, تسع: 9, تسعه: 9,
  عشر: 10, عشره: 10,
};
const AR_TEENS: Record<string, number> = {
  احدعش: 11, حدعش: 11, اطنعش: 12, اثنعش: 12, ثنعش: 12, ثلطعش: 13, ثلاثطعش: 13, اربعطعش: 14, خمسطعش: 15, ستطعش: 16,
  سبعطعش: 17, ثمنطعش: 18, ثمانطعش: 18, تسعطعش: 19,
};
const AR_TENS: Record<string, number> = {
  عشرين: 20, عشرون: 20, ثلاثين: 30, ثلاثون: 30, اربعين: 40, اربعون: 40, خمسين: 50, خمسون: 50, ستين: 60, ستون: 60,
  سبعين: 70, سبعون: 70, ثمانين: 80, ثمانون: 80, تسعين: 90, تسعون: 90,
};
const AR_HUNDREDS: Record<string, number> = {
  ميه: 100, مايه: 100, مئه: 100, مية: 100, ميتين: 200, مئتين: 200, ميتان: 200, مئتان: 200, ثلاثميه: 300, ثلثميه: 300,
  اربعميه: 400, خمسميه: 500, ستميه: 600, سبعميه: 700, ثمانميه: 800, ثمنميه: 800, تسعميه: 900,
};
const AR_THOUSAND = new Set(["الف", "الاف", "آلاف"]);
const AR_TWO_THOUSAND = new Set(["الفين", "الفان"]);

const EN_SMALL: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

type NumWord = { type: "unit" | "teen" | "ten" | "hundred" | "hundreds" | "thousand" | "thousands"; value: number };

function numberWord(n: string): NumWord | null {
  if (n in AR_TEENS) return { type: "teen", value: AR_TEENS[n] };
  if (n in AR_TENS) return { type: "ten", value: AR_TENS[n] };
  if (n in AR_UNITS) return { type: "unit", value: AR_UNITS[n] };
  if (n in AR_HUNDREDS) return AR_HUNDREDS[n] === 100 ? { type: "hundred", value: 100 } : { type: "hundreds", value: AR_HUNDREDS[n] };
  if (AR_THOUSAND.has(n)) return { type: "thousand", value: 1000 };
  if (AR_TWO_THOUSAND.has(n)) return { type: "thousands", value: 2000 };
  if (n in EN_SMALL) return { type: EN_SMALL[n] >= 20 ? "ten" : EN_SMALL[n] > 10 ? "teen" : "unit", value: EN_SMALL[n] };
  if (n === "hundred") return { type: "hundred", value: 100 };
  if (n === "thousand") return { type: "thousand", value: 1000 };
  return null;
}

/** Number word allowing a leading "و" connector (خمسة وعشرين). */
function numberWordWithConnector(n: string): { word: NumWord; connector: boolean } | null {
  const direct = numberWord(n);
  if (direct) return { word: direct, connector: false };
  if (n.startsWith("و")) {
    const w = numberWord(n.slice(1));
    if (w) return { word: w, connector: true };
  }
  if (n.startsWith("ب")) {
    const w = numberWord(n.slice(1));
    if (w) return { word: w, connector: false };
  }
  return null;
}

// --------------------------------------------------------------- vocabulary

const CURRENCY_WORDS: Record<string, string | "ambiguous"> = {
  درهم: "AED", دراهم: "AED", درهما: "AED", aed: "AED", dhs: "AED", dh: "AED", dirham: "AED", dirhams: "AED",
  دولار: "USD", دولارات: "USD", usd: "USD", dollar: "USD", dollars: "USD", $: "USD",
  sar: "SAR", qar: "QAR", omr: "OMR", kwd: "KWD", bhd: "BHD",
  يورو: "EUR", eur: "EUR", euro: "EUR", euros: "EUR", "€": "EUR",
  استرليني: "GBP", gbp: "GBP", pound: "GBP", pounds: "GBP", "£": "GBP",
  ريال: "ambiguous", ريالات: "ambiguous", riyal: "ambiguous", riyals: "ambiguous", rial: "ambiguous",
  دينار: "ambiguous", دنانير: "ambiguous", dinar: "ambiguous", dinars: "ambiguous",
};
/** Qualifier after riyal/dinar. */
const CURRENCY_QUALIFIERS: Record<string, Record<string, string>> = {
  riyal: { سعودي: "SAR", saudi: "SAR", قطري: "QAR", qatari: "QAR", عماني: "OMR", omani: "OMR" },
  dinar: { كويتي: "KWD", kuwaiti: "KWD", بحريني: "BHD", bahraini: "BHD", اردني: "JOD", jordanian: "JOD" },
};

const DATE_WORDS: Record<string, number> = {
  اليوم: 0, today: 0, امس: -1, البارحه: -1, بارحه: -1, yesterday: -1,
};

const FILLER = new Set([
  "دفعت", "صرفت", "اشتريت", "شريت", "حطيت", "سجل", "سجلي", "ابي", "ابغى", "ابغي", "حق", "على", "علي", "في", "من", "عن", "مع",
  "هذا", "هذي", "ب", "و", "اني", "انا", "لي", "تقريبا", "يعني", "تكلفه", "بقيمه", "مبلغ", "add", "spent", "paid", "pay", "bought",
  "on", "for", "at", "in", "from", "with", "i", "the", "a", "an", "my", "of", "to", "and", "then", "record", "log", "about",
  "استلمت", "قبضت", "وصلني", "received", "got", "earned",
]);

const INCOME_WORDS = new Set(["استلمت", "قبضت", "وصلني", "دخل", "received", "earned", "income", "got"]);

const ACCOUNT_WORDS: Record<string, AccountHint> = {
  كاش: "cash", نقد: "cash", نقدا: "cash", نقدي: "cash", cash: "cash",
  بطاقه: "card", كارت: "card", كرت: "card", فيزا: "card", ماستر: "card", card: "card", visa: "card", mastercard: "card", credit: "card",
  بنك: "bank", تحويل: "bank", حوالة: "bank", bank: "bank", transfer: "bank",
};

const WORKSPACE_WORDS: Record<string, "personal" | "business"> = {
  شخصي: "personal", الشخصي: "personal", شخصيه: "personal", personal: "personal",
  شركه: "business", الشركه: "business", الشغل: "business", business: "business", company: "business", work: "business",
};

/** keyword → ordered candidate template keys (personal first, then business). */
const CATEGORY_WORDS: Array<[string[], string[]]> = [
  [["قهوه", "كوفي", "كافيه", "مطعم", "مطاعم", "غدا", "غداء", "عشا", "عشاء", "فطور", "ريوق", "شاي", "برجر", "بيتزا", "شاورما", "coffee", "lunch", "dinner", "breakfast", "restaurant", "cafe"], ["dining"]],
  [["بقاله", "سوبرماركت", "كارفور", "لولو", "خضار", "مقاضي", "groceries", "grocery", "supermarket", "carrefour"], ["groceries"]],
  [["بنزين", "وقود", "ديزل", "petrol", "fuel"], ["transport_fuel", "transport"]],
  [["تاكسي", "كريم", "اوبر", "taxi", "uber", "careem"], ["transport_taxi", "transport"]],
  [["سالك", "باركنق", "مواقف", "موقف", "parking", "salik", "toll"], ["transport_tolls_parking", "transport"]],
  [["كهربا", "كهرباء", "ديوا", "انترنت", "فاتوره", "اتصالات", "electricity", "water", "internet", "bill", "dewa"], ["utilities", "business_utilities"]],
  [["ايجار", "rent"], ["housing_rent", "office_rent"]],
  [["صيدليه", "دوا", "دواء", "دكتور", "مستشفى", "عياده", "pharmacy", "doctor", "medicine", "clinic", "hospital"], ["health"]],
  [["ملابس", "تسوق", "شوز", "جزمه", "clothes", "shopping", "mall"], ["shopping"]],
  [["سينما", "cinema", "movie", "العاب", "games"], ["entertainment"]],
  [["فندق", "تذكره", "طيران", "سفر", "hotel", "flight", "travel"], ["travel"]],
  [["اشتراك", "نتفلكس", "subscription", "netflix", "spotify"], ["subscriptions"]],
  [["مدرسه", "دوره", "كتب", "school", "course", "tuition", "books"], ["education"]],
  [["صدقه", "تبرع", "زكاه", "charity", "donation", "zakat"], ["charity"]],
  [["اهلي", "الوالده", "الوالد", "family"], ["family_support"]],
  [["مورد", "موردين", "supplier", "suppliers"], ["suppliers"]],
  [["اعلان", "اعلانات", "تسويق", "ads", "marketing"], ["marketing"]],
  [["راتب", "معاش", "salary"], ["salary"]],
];
const CATEGORY_INDEX = new Map<string, string[]>();
for (const [words, keys] of CATEGORY_WORDS) for (const w of words) CATEGORY_INDEX.set(w, keys);

// ------------------------------------------------------------------- dates

export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// --------------------------------------------------------------- tokenising

type Tok =
  | { t: "word"; raw: string; n: string }
  | { t: "num"; value: string; fromWords: boolean; raw: string }
  | { t: "sep" };

function tokenize(text: string): Tok[] {
  const prepared = asciiDigits(text.slice(0, MAX_CAPTURE_TEXT))
    .replace(/(\d)\s*[kK]\b/g, "$1000")
    .replace(/(\d)([^\d\s.,])/g, "$1 $2")
    .replace(/([^\d\s.,])(\d)/g, "$1 $2")
    .replace(/(\d),(\d{3})(?!\d)/g, "$1$2")
    .replace(/[،,;؛!?؟\n]+/g, " , ")
    .replace(/(^|\s)-|-(\s|$)/g, " ")
    .replace(/(\D)\.(\s|$)/g, "$1 , ");
  const out: Tok[] = [];
  for (const piece of prepared.split(/\s+/).filter(Boolean)) {
    if (piece === ",") out.push({ t: "sep" });
    else if (/^\d+(\.\d+)?$/.test(piece)) out.push({ t: "num", value: piece.replace(/^0+(?=\d)/, ""), fromWords: false, raw: piece });
    else if (piece.includes("-") && /[a-z]/i.test(piece)) for (const p of piece.split("-")) out.push({ t: "word", raw: p, n: norm(p) });
    else out.push({ t: "word", raw: piece, n: norm(piece) });
  }
  return foldNumberWords(out);
}

/** Replaces runs of number words ("خمسة وعشرين", "one hundred fifty") with a num token. */
function foldNumberWords(input: Tok[]): Tok[] {
  let toks = input;
  const out: Tok[] = [];
  let i = 0;
  while (i < toks.length) {
    const tok = toks[i];
    // digits followed by a thousand word: "5 آلاف"
    if (tok.t === "num" && toks[i + 1]?.t === "word") {
      const nw = numberWord((toks[i + 1] as { n: string }).n);
      if (nw?.type === "thousand") {
        out.push({ ...tok, value: String(Number(tok.value) * 1000) });
        i += 2;
        continue;
      }
    }
    if (tok.t !== "word") {
      out.push(tok);
      i++;
      continue;
    }
    const first = numberWordWithConnector(tok.n);
    if (!first) {
      out.push(tok);
      i++;
      continue;
    }
    // "وخمسين" after a non-number word: the "و" is a clause joiner, the rest a new number
    if (first.connector) {
      out.push({ t: "word", raw: "و", n: "و" });
      toks = [...toks.slice(0, i), { t: "word", raw: tok.raw.slice(1), n: tok.n.slice(1) }, ...toks.slice(i + 1)];
    }
    let total = 0;
    let current = 0;
    let j = i;
    let raw: string[] = [];
    let last: NumWord | null = null;
    while (j < toks.length) {
      const tj = toks[j];
      if (tj.t !== "word") break;
      let hit = numberWordWithConnector(tj.n);
      let consumed = 1;
      // English "and" / Arabic standalone "و" between number words
      if (!hit && (tj.n === "and" || tj.n === "و") && last && toks[j + 1]?.t === "word") {
        const next = numberWordWithConnector((toks[j + 1] as { n: string }).n);
        if (next) {
          hit = { word: next.word, connector: true };
          consumed = 2;
        }
      }
      if (!hit) break;
      const w = hit.word;
      // "خمسة عشر" (unit + عشر) = teen
      if (w.type === "unit" && w.value === 10 && last?.type === "unit" && !hit.connector && last.value < 10) {
        current += 10;
      } else if (w.type === "hundred") {
        current = (current || 1) * 100;
      } else if (w.type === "hundreds") {
        current += w.value;
      } else if (w.type === "thousand") {
        total += (current || 1) * 1000;
        current = 0;
      } else if (w.type === "thousands") {
        total += w.value;
        current = 0;
      } else {
        // a second plain unit without connector ends the number ("خمس عشرين" is not one number)
        if (last && !hit.connector && (last.type === "unit" || last.type === "teen" || last.type === "ten") && (w.type === "unit" || w.type === "teen" || w.type === "ten") && !(last.type === "ten" && w.type === "unit" && /[a-z]/.test(tj.n))) break;
        current += w.value;
      }
      raw.push(...toks.slice(j, j + consumed).map((t) => (t as { raw: string }).raw));
      last = w;
      j += consumed;
    }
    const value = total + current;
    if (value > 0) {
      out.push({ t: "num", value: String(value), fromWords: true, raw: raw.join(" ") });
      i = j;
    } else {
      out.push(tok);
      i++;
    }
    raw = [];
  }
  return out;
}

// ----------------------------------------------------------------- segments

const SPLITTERS = new Set(["و", "and", "then", "ثم", "بعدين", "وبعدين", "plus"]);

function segment(toks: Tok[]): Tok[][] {
  const segs: Tok[][] = [[]];
  const hasNum = (s: Tok[]) => s.some((t) => t.t === "num");
  const numAhead = (from: number) => toks.slice(from, from + 4).some((t) => t.t === "num");
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    const cur = segs[segs.length - 1];
    if (tok.t === "sep") {
      if (hasNum(cur) && numAhead(i + 1)) segs.push([]);
      continue;
    }
    if (tok.t === "word" && SPLITTERS.has(tok.n) && hasNum(cur) && numAhead(i + 1)) {
      segs.push([]);
      continue;
    }
    if (tok.t === "num" && hasNum(cur)) {
      segs.push([tok]);
      continue;
    }
    // a word with an attached "و" that starts a new clause ("وقهوة 15") also splits
    if (tok.t === "word" && tok.n.startsWith("و") && tok.n.length > 2 && hasNum(cur) && numAhead(i + 1)) {
      segs.push([{ ...tok, raw: tok.raw.slice(1), n: tok.n.slice(1) }]);
      continue;
    }
    cur.push(tok);
  }
  return segs.filter((s) => s.length > 0);
}

// ------------------------------------------------------------------- parse

function lookup<T>(n: string, table: Record<string, T> | Map<string, T>): T | undefined {
  for (const v of variants(n)) {
    const hit = table instanceof Map ? table.get(v) : table[v];
    if (hit !== undefined) return hit;
  }
  return undefined;
}

export function parseCapture(text: string, opts: ParseOptions = {}): ParsedItem[] {
  const timeZone = opts.timeZone ?? "Asia/Dubai";
  const today = todayIn(timeZone, opts.now);
  const toks = tokenize(text);
  const segs = segment(toks);

  // Date words apply to the clause they are in, and carry forward to later clauses.
  let carriedDate: number | null = null;
  const items: ParsedItem[] = [];
  let leading: Tok[] = [];

  for (const seg of segs) {
    if (!seg.some((t) => t.t === "num")) {
      // words before the first amount ("أمس في المطعم ...") belong to the next item
      leading = leading.concat(seg);
      continue;
    }
    const all = leading.concat(seg);
    leading = [];
    let amount: string | null = null;
    let fromWords = false;
    let currency: string | null = null;
    let currencyAmbiguous = false;
    let dateOffset: number | null = null;
    let kind: CaptureKind = "expense";
    let accountHint: AccountHint | null = null;
    let workspaceHint: ParsedItem["workspaceHint"] = null;
    const categoryKeys: string[] = [];
    const desc: string[] = [];
    const accountWords: string[] = [];

    for (let i = 0; i < all.length; i++) {
      const tok = all[i];
      if (tok.t === "sep") continue;
      if (tok.t === "num") {
        if (amount === null) {
          amount = tok.value;
          fromWords = tok.fromWords;
        }
        continue;
      }
      const n = tok.n;
      const next = all[i + 1];
      const nextN = next?.t === "word" ? next.n : "";
      // "أول أمس" / "day before yesterday"
      if ((n === "اول" || n === "قبل") && (nextN === "امس" || nextN === "امس")) {
        dateOffset = -2;
        i++;
        continue;
      }
      if (n === "day" && nextN === "before" && all[i + 2]?.t === "word" && (all[i + 2] as { n: string }).n === "yesterday") {
        dateOffset = -2;
        i += 2;
        continue;
      }
      const d = lookup(n, DATE_WORDS);
      if (d !== undefined) {
        dateOffset = d;
        continue;
      }
      const cur = lookup(n, CURRENCY_WORDS);
      if (cur !== undefined && currency === null) {
        if (cur === "ambiguous") {
          const family = /دينار|دنانير|dinar/.test(n) ? "dinar" : "riyal";
          const q = nextN ? CURRENCY_QUALIFIERS[family][nextN] : undefined;
          if (q) {
            currency = q;
            i++;
          } else currencyAmbiguous = true;
        } else currency = cur;
        continue;
      }
      if ((n === "us" || n === "u.s.") && /dollar/.test(nextN)) continue;
      if (INCOME_WORDS.has(n)) kind = "income";
      const ws = lookup(n, WORKSPACE_WORDS);
      if (ws) {
        workspaceHint = ws;
        continue;
      }
      const acc = lookup(n, ACCOUNT_WORDS);
      if (acc) {
        accountHint = acc;
        continue;
      }
      const cat = lookup(n, CATEGORY_INDEX);
      if (cat) {
        for (const k of cat) if (!categoryKeys.includes(k)) categoryKeys.push(k);
        if (cat.includes("salary")) kind = "income";
      }
      if (FILLER.has(n) || variants(n).some((v) => FILLER.has(v) && v.length > 2 && v === n)) continue;
      desc.push(tok.raw.replace(/^و(?=\S{2,})/, (m) => (cat || /^و[اأإ]/.test(tok.raw) ? "" : m)));
      if (!cat && /^[\p{L}][\p{L}\d]{2,}$/u.test(tok.raw)) accountWords.push(n);
    }

    if (dateOffset !== null) carriedDate = dateOffset;
    const offset = dateOffset ?? carriedDate;
    const warnings: ParseWarning[] = [];
    if (fromWords) warnings.push("amount_from_words");
    if (currencyAmbiguous) warnings.push("currency_ambiguous");
    else if (!currency && opts.defaultCurrency) {
      currency = opts.defaultCurrency;
      warnings.push("currency_assumed");
    }
    if (offset === null) warnings.push("date_assumed");
    if (workspaceHint) warnings.push("workspace_mentioned");

    items.push({
      kind,
      amount,
      currency: currencyAmbiguous ? null : currency,
      date: addDays(today, offset ?? 0),
      categoryKeys,
      accountHint,
      accountWords: accountWords.slice(0, 6),
      workspaceHint,
      description: desc.join(" ").replace(/\s+/g, " ").trim().slice(0, 140),
      warnings,
    });
    if (items.length >= MAX_ITEMS) break;
  }

  // Text with no amount at all still yields one (incomplete) item so the user
  // sees what is missing instead of a silent nothing.
  if (items.length === 0 && text.trim()) {
    const words = toks.filter((t): t is Extract<Tok, { t: "word" }> => t.t === "word");
    const categoryKeys: string[] = [];
    let dateOffset: number | null = null;
    let currency: string | null = null;
    for (const w of words) {
      const cat = lookup(w.n, CATEGORY_INDEX);
      if (cat) categoryKeys.push(...cat.filter((k) => !categoryKeys.includes(k)));
      const d = lookup(w.n, DATE_WORDS);
      if (d !== undefined) dateOffset = d;
      const c = lookup(w.n, CURRENCY_WORDS);
      if (c && c !== "ambiguous") currency = c;
    }
    const warnings: ParseWarning[] = [];
    if (!currency && opts.defaultCurrency) {
      currency = opts.defaultCurrency;
      warnings.push("currency_assumed");
    }
    if (dateOffset === null) warnings.push("date_assumed");
    items.push({
      kind: "expense",
      amount: null,
      currency,
      date: addDays(today, dateOffset ?? 0),
      categoryKeys,
      accountHint: null,
      accountWords: [],
      workspaceHint: null,
      description: words.filter((w) => !FILLER.has(w.n) && lookup(w.n, DATE_WORDS) === undefined).map((w) => w.raw).join(" ").slice(0, 140),
      warnings,
    });
  }
  return items;
}
