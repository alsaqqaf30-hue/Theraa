import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { getFinanceSettings, setFinanceSettings } from "@/server/services/bizfinance";
import { financeSettingsSchema } from "@/server/validation/capture";

type P = { workspaceId: string };
export const GET = apiRoute<P>(async ({ session, params }) => getFinanceSettings(await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:read")));
/** PUT { lockedThrough?: date|null (periods:manage), ownerDrawAs?: drawings|dividends (workspace:update) } */
export const PUT = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:read");
  return setFinanceSettings(ctx, await readJson(request, financeSettingsSchema), meta);
});
