import { z } from "zod";
import { apiRoute, readJson } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { getEnv } from "@/server/env";
import { runDueReminders } from "@/server/services/reminders";

/**
 * Development/test only («محاكاة فقط»): runs one scheduler tick at a chosen
 * instant so the 10:00 / 15:00 / 22:00 Dubai slots can be exercised now.
 * Real scheduling uses `pnpm reminders:run` from cron. Refused in production.
 */
export const POST = apiRoute(async ({ request }) => {
  if (getEnv().APP_ENV === "production") throw new AppError("FORBIDDEN", 403, "Not available in production");
  const { at } = await readJson(request, z.object({ at: z.string().datetime({ offset: true }) }).strict());
  return runDueReminders(new Date(at));
});
