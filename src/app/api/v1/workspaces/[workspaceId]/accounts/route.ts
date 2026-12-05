import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createAccount, listAccounts } from "@/server/services/ledger";
import { createAccountSchema } from "@/server/validation/capture";

type Params = { workspaceId: string };

export const GET = apiRoute<Params>(async ({ session, params }) => listAccounts(await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:read")));

export const POST = apiRoute<Params>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:write");
  const input = await readJson(request, createAccountSchema);
  return json({ data: await createAccount(ctx, input, meta) }, 201, meta.requestId);
});
