import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createRule, listRules } from "@/server/services/merchants";
import { ruleCreateSchema } from "@/server/validation/capture";

/** GET — automation rules by priority (M10-F06). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => listRules(await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read")));

/** POST { merchantId | phrase, kind?, categoryId?, financialAccountId?, priority? } */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return json({ data: await createRule(ctx, await readJson(request, ruleCreateSchema), meta) }, 201, meta.requestId);
});
