import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { receiptNoMatch } from "@/server/services/receipts";

/** POST — none of the suggested payments: create a draft expense from the receipt. */
export const POST = apiRoute<{ workspaceId: string; receiptId: string }>(async ({ session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return receiptNoMatch(ctx, params.receiptId, meta);
});
