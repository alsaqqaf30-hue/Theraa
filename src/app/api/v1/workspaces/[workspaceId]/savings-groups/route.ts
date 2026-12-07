import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createGroup, listGroups } from "@/server/services/savings-groups";
import { savingsGroupSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => listGroups(await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read")));

export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  return json({ data: await createGroup(ctx, await readJson(request, savingsGroupSchema), meta) }, 201, meta.requestId);
});
