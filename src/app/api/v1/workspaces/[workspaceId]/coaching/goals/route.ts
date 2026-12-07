import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { goalCoaching } from "@/server/services/coaching";
import { goalCoachingQuery } from "@/server/validation/capture";

/** M10-F14: advisory goal coaching; the goal is unchanged until the user edits it. */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) =>
  goalCoaching(await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read"), parseQuery(request, goalCoachingQuery)),
);
