import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { moveAllocation } from "@/server/services/budgetplan";
import { moveAllocationSchema } from "@/server/validation/capture";

/** POST { month, fromCategoryId, toCategoryId, amount } — no ledger entry */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  return (await moveAllocation(ctx, await readJson(request, moveAllocationSchema), meta)) ?? { ok: true };
});
