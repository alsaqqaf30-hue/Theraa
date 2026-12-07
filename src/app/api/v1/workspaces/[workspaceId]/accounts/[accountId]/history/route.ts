import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { balanceHistory } from "@/server/services/accounts";
import { historyQuerySchema } from "@/server/validation/capture";

/** GET ?from&to — dated changes with a running balance. */
export const GET = apiRoute<{ workspaceId: string; accountId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const q = parseQuery(request, historyQuerySchema);
  return balanceHistory(ctx, params.accountId, q.from, q.to);
});
