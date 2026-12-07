import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { extractFromText, listExtractions } from "@/server/services/sms";
import { smsExtractSchema } from "@/server/validation/capture";

/** GET — recent bank alerts (redacted) and the retention period (M08). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return listExtractions(ctx);
});

/** POST { text } — pasted bank SMS text → one reviewable draft per alert (M08-F02/F04/F05/F07). */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return json({ data: await extractFromText(ctx, await readJson(request, smsExtractSchema), meta) }, 201, meta.requestId);
});
