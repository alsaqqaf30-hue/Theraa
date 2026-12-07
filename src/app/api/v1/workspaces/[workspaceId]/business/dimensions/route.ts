import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createDimension, listDimensions } from "@/server/services/bizfinance";
import { dimensionSchema } from "@/server/validation/capture";

type P = { workspaceId: string };
export const GET = apiRoute<P>(async ({ session, params }) => listDimensions(await requireWorkspaceAccess(session.user.id, params.workspaceId, "categories:read")));
export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "categories:read");
  return json({ data: await createDimension(ctx, await readJson(request, dimensionSchema), meta) }, 201, meta.requestId);
});
