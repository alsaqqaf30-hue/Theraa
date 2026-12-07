import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { bulkRows } from "@/server/services/statements";
import { statementBulkSchema } from "@/server/validation/capture";

/** POST { from, to } — approve or reject all rows of one status. */
export const POST = apiRoute<{ workspaceId: string; importId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return bulkRows(ctx, params.importId, await readJson(request, statementBulkSchema));
});
