import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { discardDraft, updateDraft } from "@/server/services/capture";
import { updateDraftSchema } from "@/server/validation/capture";

type Params = { workspaceId: string; draftId: string };

export const PATCH = apiRoute<Params>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:write");
  const { version, ...input } = await readJson(request, updateDraftSchema);
  return updateDraft(ctx, params.draftId, version, input, meta);
});

export const DELETE = apiRoute<Params>(async ({ session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:write");
  return discardDraft(ctx, params.draftId, meta);
});
