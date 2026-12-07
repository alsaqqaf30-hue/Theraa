import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { commitImport } from "@/server/services/statements";
import { statementCommitSchema } from "@/server/validation/capture";

/** { reconcile? } — posts approved rows once each (M07-F11/F12). */
export const POST = apiRoute<{ workspaceId: string; importId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return commitImport(ctx, params.importId, await readJson(request, statementCommitSchema), meta);
});
