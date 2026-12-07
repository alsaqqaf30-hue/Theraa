import { z } from "zod";
import { apiRoute, readJson } from "@/server/api/handler";
import { cancelDeletion, deletionStatus, requestDeletion } from "@/server/services/account-deletion";

const requestSchema = z.object({ confirmEmail: z.string().min(3).max(320) });

/** M25-F11: current request, what deletion would remove or keep, and anything blocking it. */
export const GET = apiRoute(async ({ session }) => deletionStatus(session.user.id));

/** Ask to delete the account (needs a sign-in from the last 15 minutes and the typed email). */
export const POST = apiRoute(async ({ request, session, meta }) => {
  const body = await readJson(request, requestSchema);
  return { request: await requestDeletion(session, body, meta) };
});

/** Cancel a pending request during the grace period. */
export const DELETE = apiRoute(async ({ session, meta }) => ({ request: await cancelDeletion(session.user.id, meta) }));
