import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { periodSummary } from "@/server/services/ledger";
import { periodQuerySchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const { from, to } = parseQuery(request, periodQuerySchema);
  return periodSummary(ctx, from, to);
});
