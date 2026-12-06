import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { debtMetrics } from "@/server/services/loans";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => debtMetrics(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read")));
