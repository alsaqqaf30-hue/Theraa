import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { bnplExposure } from "@/server/services/bnpl";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => bnplExposure(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read")));
