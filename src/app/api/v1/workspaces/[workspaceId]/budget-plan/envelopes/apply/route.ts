import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { applyAllocation } from "@/server/services/budgetplan";
import { monthOnlySchema } from "@/server/validation/capture";

/** POST { month } — applies the suggested allocation (preview it with GET ?view=suggest first). */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  return applyAllocation(ctx, (await readJson(request, monthOnlySchema)).month, meta);
});
