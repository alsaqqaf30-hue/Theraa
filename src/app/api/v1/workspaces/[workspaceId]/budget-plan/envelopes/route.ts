import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { allocate } from "@/server/services/budgetplan";
import { allocateSchema } from "@/server/validation/capture";

/** POST { month, categoryId, amount } — sets the envelope; total ≤ available cash */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  return (await allocate(ctx, await readJson(request, allocateSchema), meta)) ?? { ok: true };
});
