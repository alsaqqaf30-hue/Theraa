import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { saveTemplate } from "@/server/services/budgetplan";
import { templateSaveSchema } from "@/server/validation/capture";

/** POST { name, month } — saves that month's targets as a template. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:read");
  return json({ data: { id: await saveTemplate(ctx, await readJson(request, templateSaveSchema), meta) } }, 201, meta.requestId);
});
