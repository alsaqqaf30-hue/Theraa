import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { netWorth } from "@/server/services/assets";
import { asOfQuerySchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) =>
  netWorth(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read"), parseQuery(request, asOfQuerySchema).asOf),
);
