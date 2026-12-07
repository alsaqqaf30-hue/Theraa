import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { validationFailed } from "@/server/errors";
import { annualPlan, envelopes, listPeriodBudgets, listTemplates, monthPlan, monthlyAverages, savingsScenario, suggestAllocation } from "@/server/services/budgetplan";
import { budgetPlanQuerySchema } from "@/server/validation/capture";

const need = (v: unknown, path: string) => {
  if (v === undefined || v === null || v === "") throw validationFailed([{ path: [path], message: "Required", code: "required" }]);
  return v as string;
};

/** GET ?view=month&month · year&year · averages&from&to(YYYY-MM)[&categoryId] · periods · envelopes&month · suggest&month · templates · scenario&from&to&savingsTarget */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  const q = parseQuery(request, budgetPlanQuerySchema);
  switch (q.view) {
    case "month": return monthPlan(ctx, need(q.month, "month"));
    case "year": return annualPlan(ctx, Number(need(q.year, "year")));
    case "averages": return monthlyAverages(ctx, need(q.from, "from"), need(q.to, "to"), q.categoryId ?? null);
    case "periods": return listPeriodBudgets(ctx);
    case "envelopes": return envelopes(ctx, need(q.month, "month"));
    case "suggest": return suggestAllocation(ctx, need(q.month, "month"));
    case "templates": return listTemplates(ctx);
    case "scenario": return savingsScenario(ctx, { from: need(q.from, "from"), to: need(q.to, "to"), savingsTarget: need(q.savingsTarget, "savingsTarget") });
  }
});
