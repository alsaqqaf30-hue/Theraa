import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createRecipient, listRecipients } from "@/server/services/personal";
import { recipientSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return listRecipients(ctx);
});

/** POST { name, relation? } — no contact details are collected. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return json({ data: await createRecipient(ctx, await readJson(request, recipientSchema), meta) }, 201, meta.requestId);
});
