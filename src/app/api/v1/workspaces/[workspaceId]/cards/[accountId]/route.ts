import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { addCardCharge, addCashback, addPoints, addStatement, getCard, payCard, saveCardProfile } from "@/server/services/cards";
import { cardActionSchema } from "@/server/validation/capture";

type P = { workspaceId: string; accountId: string };

export const GET = apiRoute<P>(async ({ session, params }) => getCard(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read"), params.accountId));

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const b = await readJson(request, cardActionSchema);
  const id = params.accountId;
  switch (b.action) {
    case "profile":
      return saveCardProfile(ctx, id, b, meta);
    case "statement":
      return addStatement(ctx, id, b, meta);
    case "pay":
      return payCard(ctx, id, b, meta);
    case "charge":
      return addCardCharge(ctx, id, b, meta);
    case "points":
      return addPoints(ctx, id, b);
    case "cashback":
      return addCashback(ctx, id, b, meta);
  }
});
