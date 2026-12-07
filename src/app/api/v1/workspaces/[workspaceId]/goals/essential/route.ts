import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { essentialSuggestion } from "@/server/services/goals";

/** Average monthly spending of the last 3 full months: a starting point for an emergency fund (M18-F02). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => essentialSuggestion(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read")));
