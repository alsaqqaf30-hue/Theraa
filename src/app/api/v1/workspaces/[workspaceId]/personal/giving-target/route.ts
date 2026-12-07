import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setGivingTarget } from "@/server/services/personal";
import { givingTargetSchema } from "@/server/validation/capture";

/** PUT { year, amount | null } */
export const PUT = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  return setGivingTarget(ctx, await readJson(request, givingTargetSchema), meta);
});
