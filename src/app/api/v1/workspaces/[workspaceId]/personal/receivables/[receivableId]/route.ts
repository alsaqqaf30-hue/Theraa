import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { recordRepayment } from "@/server/services/personal";
import { repaymentSchema } from "@/server/validation/capture";

/** POST { accountId, amount, date } — records a (partial) repayment. Not income. */
export const POST = apiRoute<{ workspaceId: string; receivableId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return recordRepayment(ctx, params.receivableId, await readJson(request, repaymentSchema), meta);
});
