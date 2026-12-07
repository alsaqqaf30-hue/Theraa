import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { cardsSummary, createCard } from "@/server/services/cards";
import { cardCreateSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => cardsSummary(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read")));

export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:write");
  return json({ data: await createCard(ctx, await readJson(request, cardCreateSchema), meta) }, 201, meta.requestId);
});
