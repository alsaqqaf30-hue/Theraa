import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setRetention } from "@/server/services/sms";
import { smsRetentionSchema } from "@/server/validation/capture";

/** PUT { retentionDays } — how long redacted alert snippets are kept (M08-F09). */
export const PUT = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:read");
  return setRetention(ctx, (await readJson(request, smsRetentionSchema)).retentionDays, meta);
});
