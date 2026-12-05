import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { editTransaction, getTransactionDetail } from "@/server/services/ledger-ops";
import { editTransactionSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string; transactionId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return getTransactionDetail(ctx, params.transactionId);
});

/** Correct a posted expense/income: reverse + re-post, with audit before/after (M06-F07). */
export const PATCH = apiRoute<{ workspaceId: string; transactionId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:post");
  return editTransaction(ctx, params.transactionId, await readJson(request, editTransactionSchema), meta);
});
