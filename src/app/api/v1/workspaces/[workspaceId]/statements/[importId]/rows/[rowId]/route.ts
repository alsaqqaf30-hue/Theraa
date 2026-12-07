import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { updateRow } from "@/server/services/statements";
import { statementRowSchema } from "@/server/validation/capture";

/** PATCH { occurredOn?, description?, amount? (signed), categoryId?, status? } — corrects / approves / rejects a staged row (M07-F11). */
export const PATCH = apiRoute<{ workspaceId: string; importId: string; rowId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return updateRow(ctx, params.importId, params.rowId, await readJson(request, statementRowSchema), meta);
});
