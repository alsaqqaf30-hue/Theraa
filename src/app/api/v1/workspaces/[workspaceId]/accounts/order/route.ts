import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { reorderAccounts } from "@/server/services/accounts";
import { accountOrderSchema } from "@/server/validation/capture";

/** PUT { ids } — display order only; balances unchanged. */
export const PUT = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:read");
  const { ids } = await readJson(request, accountOrderSchema);
  await reorderAccounts(ctx, ids, meta);
  return { ids };
});
