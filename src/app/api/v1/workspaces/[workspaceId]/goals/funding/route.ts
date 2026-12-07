import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { contribute, suggestFunding } from "@/server/services/goals";
import { goalFundingApplySchema, goalFundingSchema } from "@/server/validation/capture";

/** Suggest a split by priority (no write). */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  const b = await readJson(request, goalFundingSchema);
  return suggestFunding(ctx, b.amount, b.currency);
});

/** Apply a plan the user approved (M18-F08). */
export const PUT = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  const b = await readJson(request, goalFundingApplySchema);
  const done = [];
  for (const p of b.plan) done.push((await contribute(ctx, p.goalId, { amount: p.amount, date: b.date }, meta)).goal);
  return { applied: done.length, goals: done };
});
