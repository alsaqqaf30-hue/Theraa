import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { chooseAccount } from "@/server/services/sms";
import { smsChooseSchema } from "@/server/validation/capture";

/** POST { accountId } — choose between accounts that share the last four digits (M08-F06). */
export const POST = apiRoute<{ workspaceId: string; extractionId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return chooseAccount(ctx, params.extractionId, (await readJson(request, smsChooseSchema)).accountId, meta);
});
