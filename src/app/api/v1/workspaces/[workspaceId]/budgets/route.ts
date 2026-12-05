import { apiRoute, json, parseQuery, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createBudget, listBudgets } from "@/server/services/budgets";
import { createBudgetSchema, listBudgetsQuerySchema } from "@/server/validation/budget";

type Params = { workspaceId: string };

/** GET ?month=YYYY-MM — budgets of the month with budget, spent, remaining / over-by. */
export const GET = apiRoute<Params>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  const { month } = parseQuery(request, listBudgetsQuerySchema);
  return listBudgets(ctx, month);
});

export const POST = apiRoute<Params>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  const input = await readJson(request, createBudgetSchema);
  return json({ data: await createBudget(ctx, input, meta) }, 201, meta.requestId);
});
