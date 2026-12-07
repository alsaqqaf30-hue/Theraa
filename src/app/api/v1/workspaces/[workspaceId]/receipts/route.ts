import { apiRoute, json, parseQuery, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { exportReceiptsCsv, listReceipts, readReceiptText } from "@/server/services/receipts";
import { receiptQuerySchema, receiptTextSchema } from "@/server/validation/capture";

/** GET ?q=&from=&to=&format=csv — receipt archive and export (M09-F08). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const q = parseQuery(request, receiptQuerySchema);
  if (q.format === "csv") {
    return new Response(await exportReceiptsCsv(ctx, q), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="tharaa-receipts.csv"`, "cache-control": "no-store", "x-request-id": meta.requestId },
    });
  }
  return listReceipts(ctx, q);
});

/** POST { text } — a typed or pasted receipt (M09-F03/F04/F05). */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return json({ data: await readReceiptText(ctx, await readJson(request, receiptTextSchema), meta) }, 201, meta.requestId);
});
