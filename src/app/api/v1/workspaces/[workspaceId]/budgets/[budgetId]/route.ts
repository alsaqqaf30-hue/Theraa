import { z } from "zod";
import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { notFound } from "@/server/errors";
import { updateBudget } from "@/server/services/budgets";
import { updateBudgetSchema } from "@/server/validation/budget";

type Params = { workspaceId: string; budgetId: string };

export const PATCH = apiRoute<Params>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  if (!z.string().uuid().safeParse(params.budgetId).success) throw notFound("Budget not found");
  const input = await readJson(request, updateBudgetSchema);
  return updateBudget(ctx, params.budgetId, input, meta);
});
