import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { readReceiptFile } from "@/server/services/receipts";
import { receiptFileSchema } from "@/server/validation/capture";

/** POST { fileBase64, mediaType, fileName?, camera? } — photo, image or PDF receipt (≤5 MB, not stored) (M09-F01/F02). */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return json({ data: await readReceiptFile(ctx, await readJson(request, receiptFileSchema, 8 * 1024 * 1024), meta) }, 201, meta.requestId);
});
