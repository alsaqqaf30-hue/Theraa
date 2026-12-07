import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { getImport } from "@/server/services/statements";

export const GET = apiRoute<{ workspaceId: string; importId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return getImport(ctx, params.importId);
});
