import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { changeRole, removeMember } from "@/server/services/members";
import { roleSchema } from "@/server/validation/capture";

export const PATCH = apiRoute<{ workspaceId: string; membershipId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "members:manage");
  const { role } = await readJson(request, roleSchema);
  return changeRole(ctx, params.membershipId, role, meta);
});

export const DELETE = apiRoute<{ workspaceId: string; membershipId: string }>(async ({ session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "members:manage");
  return removeMember(ctx, params.membershipId, meta);
});
