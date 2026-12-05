import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { listMembers } from "@/server/services/members";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "members:read");
  return listMembers(ctx);
});
