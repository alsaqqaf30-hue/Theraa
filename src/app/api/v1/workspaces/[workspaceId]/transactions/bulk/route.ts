import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { bulkUpdate } from "@/server/services/txn-meta";
import { bulkUpdateSchema } from "@/server/validation/capture";

/** Bulk tags / category on selected rows only, with one batch audit event (M06-F16). */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:write");
  return bulkUpdate(ctx, await readJson(request, bulkUpdateSchema), meta);
});
