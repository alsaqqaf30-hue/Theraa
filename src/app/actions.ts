"use server";

import { cookies } from "next/headers";
import { z } from "zod";
import { LOCALE_COOKIE, THEME_COOKIE } from "@/lib/i18n";
import { getCurrentSession } from "@/server/auth/session";
import { updatePreferences } from "@/server/services/profile";
import { updatePreferencesSchema } from "@/server/validation/workspace";

const ONE_YEAR = 60 * 60 * 24 * 365;

async function setPrefCookie(name: string, value: string) {
  (await cookies()).set(name, value, {
    path: "/",
    maxAge: ONE_YEAR,
    sameSite: "lax",
    httpOnly: true,
    secure: process.env.APP_ENV === "production",
  });
}

/** Sets UI language; persists to the profile when signed in (M25-F14). */
export async function setLocaleAction(locale: string) {
  const parsed = z.enum(["ar", "en"]).safeParse(locale);
  if (!parsed.success) return { ok: false };
  await setPrefCookie(LOCALE_COOKIE, parsed.data);
  const session = await getCurrentSession();
  if (session?.user.emailVerified) await updatePreferences(session.user.id, { locale: parsed.data });
  return { ok: true };
}

/** Sets theme preference (M25-F17). */
export async function setThemeAction(theme: string) {
  const parsed = z.enum(["system", "light", "dark"]).safeParse(theme);
  if (!parsed.success) return { ok: false };
  await setPrefCookie(THEME_COOKIE, parsed.data);
  const session = await getCurrentSession();
  if (session?.user.emailVerified) await updatePreferences(session.user.id, { theme: parsed.data });
  return { ok: true };
}

export async function savePreferencesAction(input: unknown) {
  const session = await getCurrentSession();
  if (!session?.user.emailVerified) return { ok: false as const, error: "UNAUTHENTICATED" };
  const parsed = updatePreferencesSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "VALIDATION_FAILED" };
  const profile = await updatePreferences(session.user.id, parsed.data);
  if (parsed.data.locale) await setPrefCookie(LOCALE_COOKIE, parsed.data.locale);
  if (parsed.data.theme) await setPrefCookie(THEME_COOKIE, parsed.data.theme);
  return { ok: true as const, locale: profile.locale };
}
