import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { validationFailed } from "@/server/errors";
import { breakEven, buildForecast, goalFeasibility, runway } from "@/server/services/forecast";
import { workspaceMoneySettings } from "@/server/services/ledger";
import { forecastQuerySchema } from "@/server/validation/capture";

/** GET /forecast?horizon|endDate&scenarioId — or ?tool=runway|break-even|goal with their inputs. */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const q = parseQuery(request, forecastQuerySchema);
  const tool = new URL(request.url).searchParams.get("tool");
  if (tool === "runway") return runway(ctx, { cash: q.cash, burn: q.burn });
  if (tool === "break-even") {
    if (!q.fixed || !q.margin) throw validationFailed([{ path: ["fixed"], message: "Enter fixed costs and margin", code: "required" }]);
    return breakEven(q.fixed, q.margin, (await workspaceMoneySettings(ctx)).base);
  }
  if (tool === "goal") {
    if (!q.goalId || !q.monthly) throw validationFailed([{ path: ["goalId"], message: "Choose a goal and a monthly amount", code: "required" }]);
    return goalFeasibility(ctx, q.goalId, q.monthly);
  }
  return buildForecast(ctx, { horizon: q.horizon, endDate: q.endDate, scenarioId: q.scenarioId });
});
