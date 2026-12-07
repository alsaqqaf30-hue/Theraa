/**
 * Merchant name normalisation (M06-F13) and rule matching (M10-F06). Pure.
 * Raw text is never changed; matching works on a normalised copy.
 */
import { westernDigits } from "@/lib/import/normalize";

const NOISE = new Set(["llc", "l.l.c", "fze", "fzco", "co", "est", "trading", "ae", "uae", "dxb", "auh", "dubai", "abudhabi", "sharjah", "store", "branch", "pos", "www", "com", "the", "ذ.م.م", "مؤسسة", "فرع", "دبي", "الإمارات"]);

export function normMerchant(raw: string): string {
  return westernDigits(raw ?? "")
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[ً-ْـ]/g, "")
    .replace(/(\p{L})\.(?=\p{L})/gu, "$1")
    .replace(/[#*'"`’.,:;!?()[\]{}\\/|_+=~-]+/g, " ")
    .replace(/\d+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !NOISE.has(w))
    .join(" ")
    .trim();
}

export interface CompiledRule {
  id: string;
  priority: number;
  /** Normalised phrases; the rule matches when any of them appears as whole words in the text. */
  phrases: string[];
  kind: "expense" | "income" | null;
  categoryId: string | null;
  accountId: string | null;
}

export function phraseIn(text: string, phrase: string) {
  if (!phrase) return false;
  return ` ${text} `.includes(` ${phrase} `);
}

/** Lowest priority number wins; ties go to the longer (more specific) phrase. */
export function matchRule(rules: CompiledRule[], rawText: string, kind: "expense" | "income"): CompiledRule | null {
  const text = normMerchant(rawText);
  if (!text) return null;
  let best: { r: CompiledRule; len: number } | null = null;
  for (const r of rules) {
    if (r.kind && r.kind !== kind) continue;
    const hit = r.phrases.filter((p) => phraseIn(text, p)).sort((a, b) => b.length - a.length)[0];
    if (!hit) continue;
    if (!best || r.priority < best.r.priority || (r.priority === best.r.priority && hit.length > best.len)) best = { r, len: hit.length };
  }
  return best?.r ?? null;
}
