import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createCommitment, listCommitments, upcomingOccurrences } from "@/server/services/commitments";
import { commitmentSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  const [list, upcoming] = await Promise.all([listCommitments(ctx), upcomingOccurrences(ctx)]);
  return { ...list, upcoming: upcoming.items };
});

export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  return json({ data: await createCommitment(ctx, await readJson(request, commitmentSchema), meta) }, 201, meta.requestId);
});
