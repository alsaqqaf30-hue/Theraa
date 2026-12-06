import { apiRoute, json, parseQuery, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createParty, listParties } from "@/server/services/business";
import { validationFailed } from "@/server/errors";
import { bizKindQuerySchema, partySchema } from "@/server/validation/capture";

type P = { workspaceId: string };

export const GET = apiRoute<P>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const { kind } = parseQuery(request, bizKindQuerySchema);
  if (kind !== "client" && kind !== "supplier") throw validationFailed([{ path: ["kind"], message: "client or supplier", code: "invalid" }]);
  return listParties(ctx, kind);
});

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:write");
  const body = await readJson(request, partySchema);
  return json({ data: await createParty(ctx, { ...body, email: body.email || null }, meta) }, 201, meta.requestId);
});
