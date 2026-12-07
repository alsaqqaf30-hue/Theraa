import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { updateCategory } from "@/server/services/personal";
import { categoryUpdateSchema } from "@/server/validation/capture";

/** PATCH { nameAr?, nameEn?, spendingClass? } — rename keeps every transaction link (links are by id). */
export const PATCH = apiRoute<{ workspaceId: string; categoryId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "categories:read");
  return updateCategory(ctx, params.categoryId, await readJson(request, categoryUpdateSchema), meta);
});
