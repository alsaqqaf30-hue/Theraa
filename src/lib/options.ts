import { CURRENCIES, CURRENCY_CODES } from "@/lib/money/currencies";

export const TIMEZONES = [
  "Asia/Dubai",
  "Asia/Riyadh",
  "Asia/Qatar",
  "Asia/Kuwait",
  "Asia/Bahrain",
  "Asia/Muscat",
  "Africa/Cairo",
  "Asia/Amman",
  "Europe/London",
  "UTC",
];

export function currencyOptions(locale: "ar" | "en") {
  return CURRENCY_CODES.map((code) => ({
    value: code,
    label: `${code} — ${locale === "ar" ? CURRENCIES[code].nameAr : CURRENCIES[code].nameEn}`,
  }));
}
