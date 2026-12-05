import { apiRoute, readJson } from "@/server/api/handler";
import { getReminderSettings, recentRuns, saveReminderSettings } from "@/server/services/reminders";
import { reminderSettingsSchema } from "@/server/validation/capture";

export const GET = apiRoute(async ({ session }) => ({ settings: await getReminderSettings(session.user.id), runs: await recentRuns(session.user.id) }));

export const PUT = apiRoute(async ({ request, session }) => saveReminderSettings(session.user.id, await readJson(request, reminderSettingsSchema)));
