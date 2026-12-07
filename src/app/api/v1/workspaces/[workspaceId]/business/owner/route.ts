import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { ownerContribution, ownerWithdrawal } from "@/server/services/bizfinance";
import { ownerFlowSchema } from "@/server/validation/capture";

/** POST { action: contribution (as equity|loan) | withdrawal, accountId, amount, date } */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const b = await readJson(request, ownerFlowSchema);
  const data = b.action === "contribution" ? await ownerContribution(ctx, b, meta) : await ownerWithdrawal(ctx, b, meta);
  return json({ data }, 201, meta.requestId);
});
