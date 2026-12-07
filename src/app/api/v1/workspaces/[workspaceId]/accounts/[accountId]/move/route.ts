import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { moveAccount } from "@/server/services/accounts";
import { accountMoveSchema } from "@/server/validation/capture";

/** POST { direction: up | down } */
export const POST = apiRoute<{ workspaceId: string; accountId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:read");
  return { ids: await moveAccount(ctx, params.accountId, (await readJson(request, accountMoveSchema)).direction, meta) };
});
