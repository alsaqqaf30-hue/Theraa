import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { voidTransaction } from "@/server/services/ledger";
import { voidSchema } from "@/server/validation/capture";

export const POST = apiRoute<{ workspaceId: string; transactionId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:void");
  const { reason } = await readJson(request, voidSchema);
  return voidTransaction(ctx, params.transactionId, reason, meta);
});
