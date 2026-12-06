import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setCommitmentDeadlines, setCommitmentStatus } from "@/server/services/commitments";
import { commitmentDeadlinesSchema, commitmentStatusSchema } from "@/server/validation/capture";

/** Pause, resume or cancel (history is kept). */
export const PATCH = apiRoute<{ workspaceId: string; commitmentId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  const { status } = await readJson(request, commitmentStatusSchema);
  return setCommitmentStatus(ctx, params.commitmentId, status, meta);
});

/** Trial end / cancel-by deadline (M14-F05). */
export const PUT = apiRoute<{ workspaceId: string; commitmentId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  return setCommitmentDeadlines(ctx, params.commitmentId, await readJson(request, commitmentDeadlinesSchema), meta);
});
