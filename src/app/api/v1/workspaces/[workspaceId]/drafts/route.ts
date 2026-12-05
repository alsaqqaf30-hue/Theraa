import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { listDrafts, saveDrafts } from "@/server/services/capture";
import { saveDraftsSchema } from "@/server/validation/capture";

type Params = { workspaceId: string };

// The service decides: readers see all open drafts, a contributor (write only) sees their own.
export const GET = apiRoute<Params>(async ({ session, params }) => listDrafts(await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:read")));

/** Confirmed preview → drafts (no money effect). Same eventKey twice → same drafts. */
export const POST = apiRoute<Params>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:write");
  const input = await readJson(request, saveDraftsSchema);
  return json({ data: await saveDrafts(ctx, input.channel, input.items, input.eventKey, meta) }, 201, meta.requestId);
});
