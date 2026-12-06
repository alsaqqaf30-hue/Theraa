import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { goalChallenge, setChallenge, setGoalMilestones, setGoalStatus } from "@/server/services/goals";
import { goalPatchSchema } from "@/server/validation/capture";

type P = { workspaceId: string; goalId: string };

/** The goal's savings challenge with its streak (M18-F12). */
export const GET = apiRoute<P>(async ({ session, params }) => ({ challenge: await goalChallenge(await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read"), params.goalId) }));

export const PATCH = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  const b = await readJson(request, goalPatchSchema);
  if (b.action === "archive" || b.action === "unarchive") return setGoalStatus(ctx, params.goalId, b.action, meta);
  if (b.action === "milestones") return setGoalMilestones(ctx, params.goalId, b.milestones, meta);
  if (b.action === "challenge") return { challenge: await setChallenge(ctx, params.goalId, b, meta) };
  return { challenge: await setChallenge(ctx, params.goalId, null, meta) };
});
