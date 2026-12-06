import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { getBusinessSettings, setBusinessSettings } from "@/server/services/business";
import { businessSettingsSchema } from "@/server/validation/capture";

type P = { workspaceId: string };

export const GET = apiRoute<P>(async ({ session, params }) => getBusinessSettings(await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read")));

export const PUT = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:write");
  return setBusinessSettings(ctx, await readJson(request, businessSettingsSchema), meta);
});
