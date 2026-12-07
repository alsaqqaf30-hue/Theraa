import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createMerchant, listMerchants, merchantSuggestions } from "@/server/services/merchants";
import { merchantCreateSchema } from "@/server/validation/capture";

/** GET — merchant directory with spellings and 12-month spend, plus suggestions (M06-F13). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return { merchants: await listMerchants(ctx), suggestions: await merchantSuggestions(ctx) };
});

/** POST { name, aliases?, phone?, website?, notes? } */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const { aliasesText, ...b } = await readJson(request, merchantCreateSchema);
  const aliases = [...(b.aliases ?? []), ...(aliasesText ?? "").split(/[,،\n]/).map((x) => x.trim().slice(0, 80)).filter(Boolean)].slice(0, 20);
  return json({ data: await createMerchant(ctx, { ...b, aliases }, meta) }, 201, meta.requestId);
});
