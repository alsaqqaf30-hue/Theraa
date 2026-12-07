import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { accountBalances } from "@/server/services/accounts";

/** GET — cleared, pending, drafts and projected balance. */
export const GET = apiRoute<{ workspaceId: string; accountId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const b = await accountBalances(ctx, params.accountId);
  return { accountId: b.accountId, currency: b.currency, cleared: b.cleared, pending: b.pending, drafts: b.drafts, projected: b.projected };
});
