import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { runDepreciation } from "@/server/services/bizfinance";
import { depreciationRunSchema } from "@/server/validation/capture";

/** POST { month: YYYY-MM } — posts every month not yet depreciated up to that month. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return runDepreciation(ctx, (await readJson(request, depreciationRunSchema)).month, meta);
});
