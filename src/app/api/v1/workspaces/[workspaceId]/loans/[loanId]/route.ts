import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { getLoan, recordLoanPayment, setLoanReminders, writeOffLoan } from "@/server/services/loans";
import { loanActionSchema } from "@/server/validation/capture";

type P = { workspaceId: string; loanId: string };

export const GET = apiRoute<P>(async ({ session, params }) => getLoan(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read"), params.loanId));

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const body = await readJson(request, loanActionSchema);
  if (body.action === "pay") return recordLoanPayment(ctx, params.loanId, body, meta);
  if (body.action === "writeoff") return writeOffLoan(ctx, params.loanId, body, meta);
  return setLoanReminders(ctx, params.loanId, body.enabled);
});
