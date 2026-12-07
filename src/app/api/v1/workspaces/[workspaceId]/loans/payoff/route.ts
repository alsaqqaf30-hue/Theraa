import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { comparePayoff } from "@/server/services/loans";
import { payoffSchema } from "@/server/validation/capture";

export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) =>
  comparePayoff(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read"), await readJson(request, payoffSchema)),
);
