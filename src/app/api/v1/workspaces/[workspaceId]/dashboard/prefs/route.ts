import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { getPrefs, savePrefs } from "@/server/services/dashboard";
import { dashboardPrefsSchema } from "@/server/validation/capture";

type P = { workspaceId: string };

export const GET = apiRoute<P>(async ({ session, params }) => getPrefs(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read")));

/** PUT { order?, hidden?, mask? } — the caller's own layout and privacy for this workspace. */
export const PUT = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  return savePrefs(ctx, await readJson(request, dashboardPrefsSchema), meta);
});
