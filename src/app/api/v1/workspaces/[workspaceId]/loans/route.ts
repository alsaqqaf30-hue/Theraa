import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createLoan, listLoans } from "@/server/services/loans";
import { loanSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => listLoans(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read")));

export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:write");
  return json({ data: await createLoan(ctx, await readJson(request, loanSchema), meta) }, 201, meta.requestId);
});
