import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { deletePeriodBudget } from "@/server/services/budgetplan";

export const DELETE = apiRoute<{ workspaceId: string; periodId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  await deletePeriodBudget(ctx, params.periodId);
  return { deleted: true };
});
