import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { dashboard } from "@/server/services/dashboard";
import { dashboardQuerySchema } from "@/server/validation/capture";

/** GET /dashboard?preset=today|week|month|quarter|year|ytd|all&asOf= — or ?from=&to= (inclusive). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  return dashboard(ctx, parseQuery(request, dashboardQuerySchema));
});
