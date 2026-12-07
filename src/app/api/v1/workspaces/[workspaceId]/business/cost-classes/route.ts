import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { costClasses, setCostClass } from "@/server/services/bizfinance";
import { costClassSchema } from "@/server/validation/capture";

type P = { workspaceId: string };
export const GET = apiRoute<P>(async ({ session, params }) => costClasses(await requireWorkspaceAccess(session.user.id, params.workspaceId, "categories:read")));
export const PUT = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "categories:read");
  const b = await readJson(request, costClassSchema);
  return setCostClass(ctx, b.categoryId, b.costClass, meta);
});
