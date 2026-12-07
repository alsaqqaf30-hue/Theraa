import { westernDigits } from "@/lib/import/normalize";
import { norm } from "./parse";

/**
 * WhatsApp/typed transfer command (M11-F09): "حوّل 500 من الجاري إلى التوفير", "transfer 200 from Cash to Bank".
 * Pure: finds the amount, an optional currency, and the source/destination accounts by name. It never guesses an
 * account: a missing or ambiguous name is reported in `missing` / `ambiguous` and nothing can be confirmed.
 */
export interface TransferAccount {
  id: string;
  name: string;
  currency: string;
}
export interface TransferCommand {
  amount: string | null;
  currency: string | null;
  fromId: string | null;
  toId: string | null;
  yesterday: boolean;
  missing: ("amount" | "from" | "to")[];
  ambiguous: ("from" | "to")[];
}

const VERB = /^\s*(حو[ّ]?ل|تحويل|انقل|نقل|transfer|move)(\s|$)/i;
const CUR: [RegExp, string][] = [
  [/^(درهم|دراهم|aed|dhs?|د\.?إ)$/i, "AED"],
  [/^(ريال|sar|ر\.?س)$/i, "SAR"],
  [/^(دولار|usd|\$)$/i, "USD"],
  [/^(يورو|eur|€)$/i, "EUR"],
];

export function isTransferCommand(text: string) {
  return VERB.test(text ?? "");
}

const clean = (s: string) => norm(westernDigits(s)).replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

/** The account whose (normalised) name best matches the phrase: exact, then the name inside the phrase, then the phrase inside the name. */
export function matchAccount(phrase: string, accounts: TransferAccount[]): { id: string | null; ambiguous: boolean } {
  const p = clean(phrase).replace(/^(حساب|الحساب|account|my)\s+/, "");
  if (!p) return { id: null, ambiguous: false };
  const named = accounts.map((a) => ({ a, n: clean(a.name) })).filter((x) => x.n);
  const exact = named.filter((x) => x.n === p || x.n === `ال${p}` || `ال${x.n}` === p);
  if (exact.length === 1) return { id: exact[0].a.id, ambiguous: false };
  if (exact.length > 1) return { id: null, ambiguous: true };
  const inside = named.filter((x) => ` ${p} `.includes(` ${x.n} `));
  if (inside.length) {
    const best = inside.sort((a, b) => b.n.length - a.n.length);
    if (best.length > 1 && best[0].n.length === best[1].n.length) return { id: null, ambiguous: true };
    return { id: best[0].a.id, ambiguous: false };
  }
  const contains = named.filter((x) => x.n.includes(p) || x.n.replace(/^ال/, "").includes(p.replace(/^ال/, "")));
  if (contains.length === 1) return { id: contains[0].a.id, ambiguous: false };
  return { id: null, ambiguous: contains.length > 1 };
}

export function parseTransferCommand(text: string, accounts: TransferAccount[]): TransferCommand {
  const s = westernDigits(text ?? "").replace(VERB, " ").replace(/\s+/g, " ").trim();
  const yesterday = /(^|\s)(امس|أمس|البارحه|البارحة|yesterday)(\s|$)/i.test(s);
  const body = s.replace(/(^|\s)(امس|أمس|البارحه|البارحة|yesterday|اليوم|today)(?=\s|$)/gi, " ");
  const amt = body.match(/(\d{1,3}(?:,\d{3})+|\d+)(?:[.٫](\d{1,3}))?/);
  const amount = amt ? `${amt[1].replace(/,/g, "")}${amt[2] ? `.${amt[2]}` : ""}` : null;
  let rest = amt ? body.slice(0, amt.index) + " " + body.slice(amt.index! + amt[0].length) : body;
  let currency: string | null = null;
  rest = rest
    .split(" ")
    .filter((w) => {
      const hit = CUR.find(([re]) => re.test(w));
      if (hit && !currency) {
        currency = hit[1];
        return false;
      }
      return true;
    })
    .join(" ");
  // "من X إلى Y" / "from X to Y" / "إلى Y من X"; "لـ" / "ل" before a word also means "to".
  const FROM = /(?:^|\s)(?:من|from)\s+/i;
  const TO = /(?:^|\s)(?:إلى|الى|الي|إلي|لـ|to|into)\s+|(?:^|\s)ل(?=\S)/i;
  let fromPhrase = "";
  let toPhrase = "";
  const f = rest.match(FROM);
  const t = rest.match(TO);
  if (f && t) {
    if (f.index! < t.index!) {
      fromPhrase = rest.slice(f.index! + f[0].length, t.index!);
      toPhrase = rest.slice(t.index! + t[0].length);
    } else {
      toPhrase = rest.slice(t.index! + t[0].length, f.index!);
      fromPhrase = rest.slice(f.index! + f[0].length);
    }
  } else if (f) fromPhrase = rest.slice(f.index! + f[0].length);
  else if (t) toPhrase = rest.slice(t.index! + t[0].length);
  const from = fromPhrase.trim() ? matchAccount(fromPhrase, accounts) : { id: null, ambiguous: false };
  const to = toPhrase.trim() ? matchAccount(toPhrase, accounts) : { id: null, ambiguous: false };
  const missing: TransferCommand["missing"] = [];
  const ambiguous: TransferCommand["ambiguous"] = [];
  if (!amount || Number(amount) <= 0) missing.push("amount");
  if (!from.id) {
    if (from.ambiguous) ambiguous.push("from");
    else missing.push("from");
  }
  if (!to.id) {
    if (to.ambiguous) ambiguous.push("to");
    else missing.push("to");
  }
  return { amount, currency, fromId: from.id, toId: to.id, yesterday, missing, ambiguous };
}
