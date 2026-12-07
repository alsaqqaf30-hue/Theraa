import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { aging, bizCashForecast, clientProfitability, vendorSpend } from "@/server/services/business";
import { addDays, todayIn } from "@/lib/capture/parse";
import { workspaceMoneySettings } from "@/server/services/ledger";
import { bizReportQuerySchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const q = parseQuery(request, bizReportQuerySchema);
  if (q.report === "aging_receivables") return aging(ctx, "invoice");
  if (q.report === "aging_payables") return aging(ctx, "bill");
  if (q.report === "forecast") return bizCashForecast(ctx);
  if (q.report === "profitability") return clientProfitability(ctx);
  const to = q.to ?? todayIn((await workspaceMoneySettings(ctx)).timezone);
  return vendorSpend(ctx, q.from ?? addDays(to, -365), to);
});
