import { apiRoute, readJson } from "@/server/api/handler";
import { respondToReminder } from "@/server/services/reminders";
import { reminderRespondSchema } from "@/server/validation/capture";

export const POST = apiRoute<{ runId: string }>(async ({ request, session, params }) => {
  const { action } = await readJson(request, reminderRespondSchema);
  return respondToReminder(session.user.id, params.runId, action);
});
