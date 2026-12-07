import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { archiveRecipient } from "@/server/services/personal";

/** DELETE — archives the recipient; past reports keep the name. */
export const DELETE = apiRoute<{ workspaceId: string; recipientId: string }>(async ({ session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  await archiveRecipient(ctx, params.recipientId, meta);
  return { archived: true };
});
