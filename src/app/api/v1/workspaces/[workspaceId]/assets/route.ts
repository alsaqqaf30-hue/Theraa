import { apiRoute, json, parseQuery, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createAsset, listAssets } from "@/server/services/assets";
import { asOfQuerySchema, assetSchema } from "@/server/validation/capture";

type P = { workspaceId: string };

export const GET = apiRoute<P>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  return listAssets(ctx, parseQuery(request, asOfQuerySchema).asOf);
});

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:write");
  return json({ data: await createAsset(ctx, await readJson(request, assetSchema), meta) }, 201, meta.requestId);
});
