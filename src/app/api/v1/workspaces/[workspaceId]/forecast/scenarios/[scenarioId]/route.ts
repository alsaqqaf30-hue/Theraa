import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { deleteScenario, saveScenario } from "@/server/services/forecast";
import { forecastScenarioSchema } from "@/server/validation/capture";

type P = { workspaceId: string; scenarioId: string };

export const PUT = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  return saveScenario(ctx, { ...(await readJson(request, forecastScenarioSchema)), id: params.scenarioId }, meta);
});

export const DELETE = apiRoute<P>(async ({ session, params }) => deleteScenario(await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write"), params.scenarioId));
