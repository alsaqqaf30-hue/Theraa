import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { listImports, uploadStatement } from "@/server/services/statements";
import { statementUploadSchema } from "@/server/validation/capture";

/** GET — import history (M07-F13). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return listImports(ctx);
});

/** POST { fileName, contentBase64, accountId, delimiter?, encoding?, sheet? } — stages a CSV/XLSX statement (≤2 MB). */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return json({ data: await uploadStatement(ctx, await readJson(request, statementUploadSchema, 3 * 1024 * 1024), meta) }, 201, meta.requestId);
});
