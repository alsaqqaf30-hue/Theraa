import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setPending } from "@/server/services/accounts";
import { pendingSchema } from "@/server/validation/capture";

/** POST { pending } — mark a posted entry pending, or clear it. Nothing is posted again. */
export const POST = apiRoute<{ workspaceId: string; transactionId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const { pending } = await readJson(request, pendingSchema);
  await setPending(ctx, params.transactionId, pending, meta);
  return { transactionId: params.transactionId, pending };
});
