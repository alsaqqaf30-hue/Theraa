import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { deleteMerchant, updateMerchant } from "@/server/services/merchants";
import { merchantUpdateSchema } from "@/server/validation/capture";

type P = { workspaceId: string; merchantId: string };

/** PATCH { name?, addAliases?, alias?, removeAliasIds?, phone?, website?, notes? } */
export const PATCH = apiRoute<P>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const { alias, ...rest } = await readJson(request, merchantUpdateSchema);
  return updateMerchant(ctx, params.merchantId, { ...rest, addAliases: [...(rest.addAliases ?? []), ...(alias ? [alias] : [])] });
});

export const DELETE = apiRoute<P>(async ({ session, params }) => deleteMerchant(await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read"), params.merchantId));
