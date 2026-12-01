import { ar, type Dictionary } from "./ar";
import { en } from "./en";

export type Locale = "ar" | "en";
export const LOCALES: Locale[] = ["ar", "en"];
export const DEFAULT_LOCALE: Locale = "ar";
export const LOCALE_COOKIE = "tharaa_locale";
export const THEME_COOKIE = "tharaa_theme";
export type ThemePreference = "system" | "light" | "dark";

export function isLocale(v: unknown): v is Locale {
  return v === "ar" || v === "en";
}

export function getDictionary(locale: Locale): Dictionary {
  return locale === "en" ? en : ar;
}

export function dirOf(locale: Locale): "rtl" | "ltr" {
  return locale === "ar" ? "rtl" : "ltr";
}

/** Replaces {name} placeholders. */
export function fmt(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? `{${k}}`));
}

export type { Dictionary };
