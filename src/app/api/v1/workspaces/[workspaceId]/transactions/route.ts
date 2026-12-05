import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { searchTransactions } from "@/server/services/ledger-ops";
import { transactionQuerySchema } from "@/server/validation/capture";

/** Search, filter, sort and page posted money (M06-F09..F11). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return searchTransactions(ctx, parseQuery(request, transactionQuerySchema));
});
