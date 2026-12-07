import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { listScenarios, saveScenario } from "@/server/services/forecast";
import { forecastScenarioSchema } from "@/server/validation/capture";

type P = { workspaceId: string };

export const GET = apiRoute<P>(async ({ session, params }) => listScenarios(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read")));

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  return json({ data: await saveScenario(ctx, await readJson(request, forecastScenarioSchema), meta) }, 201, meta.requestId);
});
