import { apiRoute, json, parseQuery, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createDoc, listDocs } from "@/server/services/business";
import { validationFailed } from "@/server/errors";
import { bizDocSchema, bizKindQuerySchema } from "@/server/validation/capture";

type P = { workspaceId: string };

export const GET = apiRoute<P>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const { kind } = parseQuery(request, bizKindQuerySchema);
  if (kind !== "invoice" && kind !== "bill") throw validationFailed([{ path: ["kind"], message: "invoice or bill", code: "invalid" }]);
  return listDocs(ctx, kind);
});

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:write");
  return json({ data: await createDoc(ctx, await readJson(request, bizDocSchema), meta) }, 201, meta.requestId);
});
