/**
 * Supported ISO 4217 currencies and their minor-unit exponents.
 * Mirrors the `currencies` reference table (migration 0002); an integration
 * test asserts the two stay identical.
 */
export const CURRENCIES = {
  AED: { minorUnit: 2, numeric: "784", nameEn: "UAE Dirham", nameAr: "درهم إماراتي", symbol: "د.إ" },
  SAR: { minorUnit: 2, numeric: "682", nameEn: "Saudi Riyal", nameAr: "ريال سعودي", symbol: "ر.س" },
  QAR: { minorUnit: 2, numeric: "634", nameEn: "Qatari Riyal", nameAr: "ريال قطري", symbol: "ر.ق" },
  KWD: { minorUnit: 3, numeric: "414", nameEn: "Kuwaiti Dinar", nameAr: "دينار كويتي", symbol: "د.ك" },
  BHD: { minorUnit: 3, numeric: "048", nameEn: "Bahraini Dinar", nameAr: "دينار بحريني", symbol: "د.ب" },
  OMR: { minorUnit: 3, numeric: "512", nameEn: "Omani Rial", nameAr: "ريال عماني", symbol: "ر.ع" },
  EGP: { minorUnit: 2, numeric: "818", nameEn: "Egyptian Pound", nameAr: "جنيه مصري", symbol: "ج.م" },
  JOD: { minorUnit: 3, numeric: "400", nameEn: "Jordanian Dinar", nameAr: "دينار أردني", symbol: "د.أ" },
  USD: { minorUnit: 2, numeric: "840", nameEn: "US Dollar", nameAr: "دولار أمريكي", symbol: "$" },
  EUR: { minorUnit: 2, numeric: "978", nameEn: "Euro", nameAr: "يورو", symbol: "€" },
  GBP: { minorUnit: 2, numeric: "826", nameEn: "Pound Sterling", nameAr: "جنيه إسترليني", symbol: "£" },
  INR: { minorUnit: 2, numeric: "356", nameEn: "Indian Rupee", nameAr: "روبية هندية", symbol: "₹" },
  PKR: { minorUnit: 2, numeric: "586", nameEn: "Pakistani Rupee", nameAr: "روبية باكستانية", symbol: "₨" },
  JPY: { minorUnit: 0, numeric: "392", nameEn: "Japanese Yen", nameAr: "ين ياباني", symbol: "¥" },
} as const satisfies Record<string, { minorUnit: number; numeric: string; nameEn: string; nameAr: string; symbol: string }>;

export type CurrencyCode = keyof typeof CURRENCIES;

export const DEFAULT_CURRENCY: CurrencyCode = "AED";

export const CURRENCY_CODES = Object.keys(CURRENCIES) as CurrencyCode[];

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CURRENCIES, value);
}

export function minorUnitOf(code: CurrencyCode): number {
  return CURRENCIES[code].minorUnit;
}
