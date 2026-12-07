import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { setMapping } from "@/server/services/statements";
import { statementMappingSchema } from "@/server/validation/capture";

/** { mapping?, dateFormat?, openingBalance?, closingBalance? } — column mapping and date format (M07-F05/F06/F07/F09). */
export const PUT = apiRoute<{ workspaceId: string; importId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return setMapping(ctx, params.importId, await readJson(request, statementMappingSchema), meta);
});
