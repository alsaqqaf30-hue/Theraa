import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { listReimbursements, recordReimbursable } from "@/server/services/bizfinance";
import { reimbursableSchema } from "@/server/validation/capture";

type P = { workspaceId: string };
export const GET = apiRoute<P>(async ({ session, params }) => listReimbursements(await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read")));
export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const id = await recordReimbursable(ctx, await readJson(request, reimbursableSchema), meta);
  return json({ data: (await listReimbursements(ctx)).find((r) => r.id === id) }, 201, meta.requestId);
});
