import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { postDraft } from "@/server/services/capture";

/** The explicit posting step. Idempotent: posting again returns the same transaction. */
export const POST = apiRoute<{ workspaceId: string; draftId: string }>(async ({ session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:write");
  return postDraft(ctx, params.draftId, meta);
});
