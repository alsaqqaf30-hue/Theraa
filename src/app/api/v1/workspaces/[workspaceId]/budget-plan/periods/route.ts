import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createPeriodBudget } from "@/server/services/budgetplan";
import { periodBudgetSchema } from "@/server/validation/capture";

/** POST { categoryId, period: week|year|custom, startDate, endDate? (custom), amount } */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  return json({ data: { id: await createPeriodBudget(ctx, await readJson(request, periodBudgetSchema), meta) } }, 201, meta.requestId);
});
