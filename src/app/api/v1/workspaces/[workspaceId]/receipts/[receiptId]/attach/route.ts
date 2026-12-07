import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { attachReceipt } from "@/server/services/receipts";
import { receiptAttachSchema } from "@/server/validation/capture";

/** POST { transactionId } — link the receipt to an existing expense instead of creating another (M09-F07). */
export const POST = apiRoute<{ workspaceId: string; receiptId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return attachReceipt(ctx, params.receiptId, (await readJson(request, receiptAttachSchema)).transactionId, meta);
});
