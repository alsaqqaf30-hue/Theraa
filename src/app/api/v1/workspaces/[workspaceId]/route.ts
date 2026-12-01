import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { getWorkspaceDetail, updateWorkspace } from "@/server/services/workspaces";
import { updateWorkspaceSchema } from "@/server/validation/workspace";

type Params = { workspaceId: string };

export const GET = apiRoute<Params>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:read");
  return getWorkspaceDetail(ctx);
});

export const PATCH = apiRoute<Params>(async ({ request, session, params, meta }) => {
  // Authorise BEFORE reading the body so unauthorised callers learn nothing from validation errors.
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:update");
  const input = await readJson(request, updateWorkspaceSchema);
  return updateWorkspace(ctx, input, meta);
});
