import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { validationFailed } from "@/server/errors";
import { balanceSheet, profitAndLoss, vatSummary } from "@/server/services/bizfinance";
import { statementQuerySchema } from "@/server/validation/capture";

/** GET ?report=pnl&from&to&basis=accrual|cash&by=project|cost_center · report=balance-sheet&asOf · report=vat&from&to */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const q = parseQuery(request, statementQuerySchema);
  if (q.report === "balance-sheet") {
    if (!q.asOf) throw validationFailed([{ path: ["asOf"], message: "Choose a date", code: "required" }]);
    return balanceSheet(ctx, q.asOf);
  }
  if (!q.from || !q.to) throw validationFailed([{ path: ["from"], message: "Choose a period", code: "required" }]);
  if (q.report === "vat") return vatSummary(ctx, q.from, q.to);
  return profitAndLoss(ctx, { from: q.from, to: q.to, basis: q.basis, by: q.by ?? null });
});
