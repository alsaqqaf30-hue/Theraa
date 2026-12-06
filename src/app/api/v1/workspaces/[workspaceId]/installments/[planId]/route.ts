import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { getPlan, moveInstallment, payInstallment, recordLateFee, settleEarly } from "@/server/services/bnpl";
import { bnplActionSchema } from "@/server/validation/capture";

type P = { workspaceId: string; planId: string };

export const GET = apiRoute<P>(async ({ session, params }) => getPlan(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read"), params.planId));

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const body = await readJson(request, bnplActionSchema);
  if (body.action === "pay") return payInstallment(ctx, params.planId, body, meta);
  if (body.action === "late_fee") return recordLateFee(ctx, params.planId, body, meta);
  if (body.action === "move") return moveInstallment(ctx, params.planId, body, meta);
  return settleEarly(ctx, params.planId, body, meta);
});
