import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { previewCapture } from "@/server/services/capture";
import { captureTextSchema } from "@/server/validation/capture";

/** POST {text} → editable preview items. Saves NOTHING. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:write");
  const { text } = await readJson(request, captureTextSchema);
  return previewCapture(ctx, text);
});
