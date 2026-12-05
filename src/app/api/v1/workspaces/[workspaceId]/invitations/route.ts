import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createInvitation, listInvitations } from "@/server/services/members";
import { inviteSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "members:manage");
  return listInvitations(ctx);
});

/** The raw token is only placed in the emailed link (dev outbox locally); it is never returned here. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "members:manage");
  const { invitation } = await createInvitation(ctx, await readJson(request, inviteSchema), meta);
  return json({ data: invitation }, 201, meta.requestId);
});
