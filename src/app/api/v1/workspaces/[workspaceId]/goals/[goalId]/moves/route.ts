import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { contribute, withdraw } from "@/server/services/goals";
import { goalMoveSchema } from "@/server/validation/capture";

/** Contribution (+, optionally with a real transfer) or withdrawal (−). Never an expense (M18-F03/F04). */
export const POST = apiRoute<{ workspaceId: string; goalId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  const b = await readJson(request, goalMoveSchema);
  return b.action === "contribute" ? contribute(ctx, params.goalId, b, meta) : withdraw(ctx, params.goalId, b, meta);
});
