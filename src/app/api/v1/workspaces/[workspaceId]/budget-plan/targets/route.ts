import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setTarget } from "@/server/services/budgetplan";
import { targetSchema } from "@/server/validation/capture";

/** PUT { categoryId, month? (none = every month), amount? (empty removes), snoozed? } */
export const PUT = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  const b = await readJson(request, targetSchema);
  await setTarget(ctx, b, meta);
  return b;
});
