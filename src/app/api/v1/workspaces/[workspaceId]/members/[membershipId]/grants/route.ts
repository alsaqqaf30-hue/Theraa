import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setGrant } from "@/server/services/members";
import { grantSchema } from "@/server/validation/capture";

export const PUT = apiRoute<{ workspaceId: string; membershipId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "members:manage");
  const { permission, effect } = await readJson(request, grantSchema);
  return setGrant(ctx, params.membershipId, permission, effect, meta);
});
