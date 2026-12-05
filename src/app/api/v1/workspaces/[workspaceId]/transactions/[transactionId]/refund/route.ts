import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createRefund } from "@/server/services/ledger-ops";
import { refundSchema } from "@/server/validation/capture";

export const POST = apiRoute<{ workspaceId: string; transactionId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:post");
  return createRefund(ctx, params.transactionId, await readJson(request, refundSchema), meta);
});
