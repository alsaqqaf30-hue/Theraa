import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { revokeInvitation } from "@/server/services/members";

export const DELETE = apiRoute<{ workspaceId: string; invitationId: string }>(async ({ session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "members:manage");
  return revokeInvitation(ctx, params.invitationId, meta);
});
