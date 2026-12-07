import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createGoal, listGoals } from "@/server/services/goals";
import { goalSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => listGoals(await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read"), { includeArchived: true }));

export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  return json({ data: await createGoal(ctx, await readJson(request, goalSchema), meta) }, 201, meta.requestId);
});
