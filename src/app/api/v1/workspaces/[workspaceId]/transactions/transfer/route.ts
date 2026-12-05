import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createTransfer } from "@/server/services/ledger-ops";
import { transferSchema } from "@/server/validation/capture";

export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:post");
  return createTransfer(ctx, await readJson(request, transferSchema), meta);
});
