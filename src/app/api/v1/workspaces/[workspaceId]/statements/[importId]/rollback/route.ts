import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { rollbackImport } from "@/server/services/statements";
import { statementRollbackSchema } from "@/server/validation/capture";

/** { reason } — voids the batch's unreconciled postings (M07-F13). */
export const POST = apiRoute<{ workspaceId: string; importId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return rollbackImport(ctx, params.importId, (await readJson(request, statementRollbackSchema)).reason, meta);
});
