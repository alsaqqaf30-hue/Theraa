import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { applyTemplate } from "@/server/services/budgetplan";
import { templateApplySchema } from "@/server/validation/capture";

/** POST { month, workspaceId? (another workspace of yours), apply } — apply=false previews the matches. */
export const POST = apiRoute<{ workspaceId: string; templateId: string }>(async ({ request, session, params, meta }) => {
  const src = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  const b = await readJson(request, templateApplySchema);
  const dst = b.workspaceId && b.workspaceId !== params.workspaceId ? await requireWorkspaceAccess(session.user.id, b.workspaceId, "budgets:read") : src;
  return applyTemplate(src, params.templateId, dst, b.month, b.apply, meta);
});
