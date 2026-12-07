import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { listFixedAssets, registerFixedAsset } from "@/server/services/bizfinance";
import { fixedAssetSchema } from "@/server/validation/capture";

type P = { workspaceId: string };
export const GET = apiRoute<P>(async ({ session, params }) => listFixedAssets(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read")));
export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:read");
  const id = await registerFixedAsset(ctx, await readJson(request, fixedAssetSchema), meta);
  return json({ data: (await listFixedAssets(ctx)).find((a) => a.id === id) }, 201, meta.requestId);
});
