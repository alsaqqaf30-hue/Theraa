import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setEnvelopePolicy } from "@/server/services/budgetplan";
import { envelopePolicySchema } from "@/server/validation/capture";

/** POST { categoryId, policy: reset|carry|refill, refill? } */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  return (await setEnvelopePolicy(ctx, await readJson(request, envelopePolicySchema), meta)) ?? { ok: true };
});
