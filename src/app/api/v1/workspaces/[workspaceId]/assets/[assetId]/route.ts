import { apiRoute, parseQuery, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { addValuation, getAsset, recordTrade } from "@/server/services/assets";
import { asOfQuerySchema, assetActionSchema } from "@/server/validation/capture";

type P = { workspaceId: string; assetId: string };

export const GET = apiRoute<P>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  return getAsset(ctx, params.assetId, parseQuery(request, asOfQuerySchema).asOf);
});

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const body = await readJson(request, assetActionSchema);
  if (body.action === "valuation") return addValuation(ctx, params.assetId, body, meta);
  return recordTrade(ctx, params.assetId, body, meta);
});
