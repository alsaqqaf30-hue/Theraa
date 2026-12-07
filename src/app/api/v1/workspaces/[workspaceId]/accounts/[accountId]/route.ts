import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setArchived, updateAccount } from "@/server/services/accounts";
import { accountUpdateSchema } from "@/server/validation/capture";

/** PATCH { name?, institutionName?, maskedIdentifier? (last four), groupLabel?, archived? } */
export const PATCH = apiRoute<{ workspaceId: string; accountId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:read");
  const { archived, ...rest } = await readJson(request, accountUpdateSchema);
  if (Object.keys(rest).length) await updateAccount(ctx, params.accountId, rest, meta);
  if (archived !== undefined) await setArchived(ctx, params.accountId, archived, meta);
  return { id: params.accountId };
});
