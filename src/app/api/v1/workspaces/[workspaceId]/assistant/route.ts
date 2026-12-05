import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { runAssistant } from "@/server/services/assistant";
import { assistantSchema } from "@/server/validation/capture";

/** Text in, text (+ optional editable previews) out. The voice reply speaks this same text. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:read");
  const { text, locale } = await readJson(request, assistantSchema);
  return runAssistant(ctx, text, locale);
});
