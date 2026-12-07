import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale } from "@/lib/i18n";
import { apiRoute } from "@/server/api/handler";
import { diagnostics } from "@/server/services/support";

/** M25-F24: copyable diagnostics without financial or personal text. */
export const GET = apiRoute(async ({ request, session }) => {
  const m = (request.headers.get("cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=([^;]+)`));
  const locale = m && isLocale(m[1]) ? m[1] : DEFAULT_LOCALE;
  return diagnostics(session.user.id, locale);
});
