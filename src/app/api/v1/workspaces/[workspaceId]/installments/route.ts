import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createPlan, listPlans } from "@/server/services/bnpl";
import { bnplPlanSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => listPlans(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read")));

export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:write");
  return json({ data: await createPlan(ctx, await readJson(request, bnplPlanSchema), meta) }, 201, meta.requestId);
});
