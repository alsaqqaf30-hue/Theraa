import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { recordPayment } from "@/server/services/business";
import { bizPaymentSchema } from "@/server/validation/capture";

export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return json({ data: await recordPayment(ctx, await readJson(request, bizPaymentSchema), meta) }, 201, meta.requestId);
});
