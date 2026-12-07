import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createDebitCard } from "@/server/services/accounts";
import { debitCardSchema } from "@/server/validation/capture";

/** POST { name, linkedAccountId, maskedIdentifier? } — a debit card that posts to its bank account. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:read");
  return json({ data: await createDebitCard(ctx, await readJson(request, debitCardSchema), meta) }, 201, meta.requestId);
});
