import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setTransactionMeta } from "@/server/services/txn-meta";
import { transactionMetaSchema } from "@/server/validation/capture";

/** Tags and notes (M06-F14). Labels only: no ledger change. */
export const PATCH = apiRoute<{ workspaceId: string; transactionId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:write");
  return setTransactionMeta(ctx, params.transactionId, await readJson(request, transactionMetaSchema), meta);
});
