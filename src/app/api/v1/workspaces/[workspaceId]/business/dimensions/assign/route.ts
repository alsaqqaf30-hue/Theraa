import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { assignDimensions } from "@/server/services/bizfinance";
import { assignDimensionsSchema } from "@/server/validation/capture";

/** PUT { transactionId, projectId?: uuid|null, costCenterId?: uuid|null } */
export const PUT = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const { transactionId, ...rest } = await readJson(request, assignDimensionsSchema);
  return assignDimensions(ctx, transactionId, rest, meta);
});
