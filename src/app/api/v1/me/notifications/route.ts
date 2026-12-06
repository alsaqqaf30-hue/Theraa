import { apiRoute, readJson } from "@/server/api/handler";
import { getNotificationPrefs, recentNotifications, saveNotificationPrefs } from "@/server/services/notifications";
import { notificationPrefsSchema } from "@/server/validation/capture";

export const GET = apiRoute(async ({ session }) => ({ prefs: await getNotificationPrefs(session.user.id), log: await recentNotifications(session.user.id) }));

export const PUT = apiRoute(async ({ request, session }) => saveNotificationPrefs(session.user.id, await readJson(request, notificationPrefsSchema)));
