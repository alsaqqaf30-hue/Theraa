import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { settleReimbursement } from "@/server/services/bizfinance";
import { settleReimbursementSchema } from "@/server/validation/capture";

/** POST { accountId, date } — pays the owner/employee back. */
export const POST = apiRoute<{ workspaceId: string; reimbursementId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return settleReimbursement(ctx, params.reimbursementId, await readJson(request, settleReimbursementSchema), meta);
});
