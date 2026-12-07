import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { cashflowWarning } from "@/server/services/coaching";
import { cashflowWarningQuery } from "@/server/validation/capture";

/** M10-F12: explanation of the forecast's first shortfall (or the lowest point when there is none). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) =>
  cashflowWarning(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read"), parseQuery(request, cashflowWarningQuery)),
);
