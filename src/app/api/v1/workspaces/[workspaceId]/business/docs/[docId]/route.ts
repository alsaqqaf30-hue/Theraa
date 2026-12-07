import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { approveBill, creditNote, getDoc, issueInvoice, rejectBill, setForecast, submitBill, voidDoc, writeOffInvoice } from "@/server/services/business";
import { bizDocActionSchema } from "@/server/validation/capture";

type P = { workspaceId: string; docId: string };

export const GET = apiRoute<P>(async ({ session, params }) => getDoc(await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read"), params.docId));

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const body = await readJson(request, bizDocActionSchema);
  const id = params.docId;
  switch (body.action) {
    case "issue":
      return issueInvoice(ctx, id, meta);
    case "submit":
      return submitBill(ctx, id, meta);
    case "approve":
      return approveBill(ctx, id, meta);
    case "reject":
      return rejectBill(ctx, id, body.reason, meta);
    case "void":
      return voidDoc(ctx, id, meta);
    case "credit_note":
      return creditNote(ctx, id, body, meta);
    case "write_off":
      return writeOffInvoice(ctx, id, body, meta);
    case "forecast":
      return setForecast(ctx, id, body, meta);
  }
});
