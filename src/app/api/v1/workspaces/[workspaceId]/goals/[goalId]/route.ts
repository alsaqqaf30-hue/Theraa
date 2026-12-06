import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setGoalStatus } from "@/server/services/goals";
import { goalStatusSchema } from "@/server/validation/capture";

export const PATCH = apiRoute<{ workspaceId: string; goalId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  return setGoalStatus(ctx, params.goalId, (await readJson(request, goalStatusSchema)).action, meta);
});
