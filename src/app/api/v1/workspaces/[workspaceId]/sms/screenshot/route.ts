import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { extractFromScreenshot } from "@/server/services/sms";
import { smsScreenshotSchema } from "@/server/validation/capture";

/** POST { imageBase64, mediaType } — screenshot of bank alerts (≤4 MB, not stored) (M08-F01/F03). */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return json({ data: await extractFromScreenshot(ctx, await readJson(request, smsScreenshotSchema, 6 * 1024 * 1024), meta) }, 201, meta.requestId);
});
