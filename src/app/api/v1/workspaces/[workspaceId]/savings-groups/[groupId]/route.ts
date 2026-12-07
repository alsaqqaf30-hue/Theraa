import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { contributeRound, getGroup, receivePayout } from "@/server/services/savings-groups";
import { savingsGroupActionSchema } from "@/server/validation/capture";

type P = { workspaceId: string; groupId: string };

export const GET = apiRoute<P>(async ({ session, params }) => getGroup(await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read"), params.groupId));

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  const b = await readJson(request, savingsGroupActionSchema);
  return b.action === "contribute" ? contributeRound(ctx, params.groupId, b, meta) : receivePayout(ctx, params.groupId, b, meta);
});
