import { apiRoute, readJson } from "@/server/api/handler";
import { updatePreferences } from "@/server/services/profile";
import { updatePreferencesSchema } from "@/server/validation/workspace";

export const PATCH = apiRoute(async ({ request, session, meta }) => {
  const input = await readJson(request, updatePreferencesSchema);
  const profile = await updatePreferences(session.user.id, input, meta);
  return {
    locale: profile.locale,
    theme: profile.theme,
    timezone: profile.timezone,
    defaultCurrency: profile.defaultCurrency,
    weekStartsOn: profile.weekStartsOn,
    displayName: profile.displayName,
  };
});
