import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { listReceivables, recordPaidOnBehalf } from "@/server/services/personal";
import { paidOnBehalfSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return listReceivables(ctx);
});

/** POST { person, accountId, amount, date, description? } — money paid for someone else (not an expense). */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const id = await recordPaidOnBehalf(ctx, await readJson(request, paidOnBehalfSchema), meta);
  return json({ data: (await listReceivables(ctx)).items.find((x) => x.id === id) }, 201, meta.requestId);
});
