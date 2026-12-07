import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { listReconciliations, reconcile } from "@/server/services/accounts";
import { reconcileSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string; accountId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  return listReconciliations(ctx, params.accountId);
});

/** POST { statementDate, statementBalance, adjust? } — closes when the difference is zero. */
export const POST = apiRoute<{ workspaceId: string; accountId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  return json({ data: await reconcile(ctx, params.accountId, await readJson(request, reconcileSchema), meta) }, 201, meta.requestId);
});
