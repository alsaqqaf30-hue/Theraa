import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { assignRecipient } from "@/server/services/personal";
import { assignRecipientSchema } from "@/server/validation/capture";

/** POST { transactionId, recipientId | null } */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const b = await readJson(request, assignRecipientSchema);
  await assignRecipient(ctx, b.transactionId, b.recipientId, meta);
  return b;
});
