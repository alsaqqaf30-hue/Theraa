import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { deleteView } from "@/server/services/reports";

export const DELETE = apiRoute<{ workspaceId: string; viewId: string }>(async ({ session, params }) =>
  deleteView(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read"), params.viewId),
);
