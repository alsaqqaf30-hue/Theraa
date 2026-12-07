import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { rollover } from "@/server/services/budgetplan";
import { monthOnlySchema } from "@/server/validation/capture";

/** POST { month } — closes that month's envelopes per policy, once. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  return rollover(ctx, (await readJson(request, monthOnlySchema)).month, meta);
});
