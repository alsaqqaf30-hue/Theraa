import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { goalScenario } from "@/server/services/goals";
import { goalScenarioSchema } from "@/server/validation/capture";

/** What-if only: nothing is saved (M18-F10). */
export const POST = apiRoute<{ workspaceId: string; goalId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  return goalScenario(ctx, params.goalId, await readJson(request, goalScenarioSchema));
});
