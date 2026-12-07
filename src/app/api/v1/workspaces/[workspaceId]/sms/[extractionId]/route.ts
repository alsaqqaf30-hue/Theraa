import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { dismissExtraction } from "@/server/services/sms";

/** DELETE — dismiss an alert (its snippet is removed at once). */
export const DELETE = apiRoute<{ workspaceId: string; extractionId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return dismissExtraction(ctx, params.extractionId);
});
