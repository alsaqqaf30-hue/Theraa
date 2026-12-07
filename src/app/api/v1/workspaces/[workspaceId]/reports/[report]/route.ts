import { eq } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { getDb } from "@/server/db/client";
import { tenants } from "@/server/db/schema";
import { notFound, validationFailed } from "@/server/errors";
import { workspaceMoneySettings } from "@/server/services/ledger";
import { analytics, balanceSheetComparison, budgetVariance, cashFlowStatement, comparePeriods, exportCsv, merchantReport, netWorthHistory, tagReport } from "@/server/services/reports";
import { reportQuerySchema } from "@/server/validation/capture";

type P = { workspaceId: string; report: string };

/** GET /reports/{analytics|compare|budget-variance|tags|merchants|cash-flow|net-worth-history|balance-sheet|export}. */
export const GET = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const q = parseQuery(request, reportQuerySchema);
  const today = todayIn((await workspaceMoneySettings(ctx)).timezone);
  const to = q.to ?? today;
  const from = q.from ?? `${to.slice(0, 7)}-01`;
  switch (params.report) {
    case "analytics":
      return analytics(ctx, from, to);
    case "compare":
      if (!q.compareFrom || !q.compareTo) throw validationFailed([{ path: ["compareFrom"], message: "Choose the second period", code: "required" }]);
      return comparePeriods(ctx, { from, to }, { from: q.compareFrom, to: q.compareTo });
    case "budget-variance":
      return budgetVariance(ctx, q.month ?? today.slice(0, 7));
    case "tags":
      return tagReport(ctx, from, to);
    case "merchants":
      return merchantReport(ctx, from, to);
    case "cash-flow":
      return cashFlowStatement(ctx, from, to);
    case "net-worth-history":
      return netWorthHistory(ctx, q.from ?? addDays(to, -365), to);
    case "balance-sheet":
      return balanceSheetComparison(ctx, q.a ?? addDays(today, -30), q.b ?? today);
    case "export": {
      const [w] = await getDb().select({ name: tenants.displayName }).from(tenants).where(eq(tenants.id, ctx.tenantId));
      const body = await exportCsv(ctx, from, to, w?.name ?? "");
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="tharaa-report-${from}-${to}.csv"`, "cache-control": "no-store", "x-request-id": meta.requestId },
      });
    }
    default:
      throw notFound("Unknown report");
  }
});
