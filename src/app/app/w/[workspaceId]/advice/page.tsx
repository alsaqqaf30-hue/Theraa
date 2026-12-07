import { DebtGuidance } from "@/components/capture/AdviceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { todayIn } from "@/lib/capture/parse";
import { getI18n } from "@/lib/i18n/server";
import { cashflowWarning, goalCoaching } from "@/server/services/coaching";
import { workspaceMoneySettings } from "@/server/services/ledger";
import { merchantReport } from "@/server/services/reports";
import { getPageWorkspace } from "../access";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HORIZONS = ["d7", "d30", "d90", "m12"] as const;

/** Financial guidance (M10-F12 cash-flow warning, M10-F13 debt payoff, M10-F14 goal coaching, M22-F11 merchant report). Read-only. */
export default async function AdvicePage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ horizon?: string; from?: string; to?: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ locale, t }, sp, settings] = await Promise.all([getI18n(), searchParams, workspaceMoneySettings(ctx)]);
  const A = t.p5.advice;
  const ws = ctx.tenantId;
  const canReports = ctx.permissions.has("reports:read");
  const canGoals = ctx.permissions.has("budgets:read");
  if (!canReports && !canGoals) {
    return (
      <div className="space-y-6">
        <PageHeader title={A.title} />
        <p className="card p-4 text-sm" data-testid="no-access">{A.noAccess}</p>
      </div>
    );
  }
  const today = todayIn(settings.timezone);
  const horizon = (HORIZONS as readonly string[]).includes(sp.horizon ?? "") ? (sp.horizon as (typeof HORIZONS)[number]) : "d30";
  let from = sp.from && DATE.test(sp.from) ? sp.from : `${today.slice(0, 7)}-01`;
  let to = sp.to && DATE.test(sp.to) ? sp.to : today;
  if (from > to) [from, to] = [to, from];
  const [cf, goals, mr] = await Promise.all([
    canReports ? cashflowWarning(ctx, { horizon }) : null,
    canGoals ? goalCoaching(ctx) : null,
    canReports ? merchantReport(ctx, from, to) : null,
  ]);
  const hLabel = { d7: A.h7, d30: A.h30, d90: A.h90, m12: A.h12 };
  return (
    <div className="space-y-6" data-testid="advice-page">
      <PageHeader title={A.title} subtitle={A.subtitle} />

      {cf && (
        <section className="card space-y-3 p-4" data-testid="cashflow-warning" data-status={cf.status}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{A.cashflow}</h2>
            <form method="get" className="flex items-end gap-2 text-sm">
              <input type="hidden" name="from" value={from} />
              <input type="hidden" name="to" value={to} />
              <label>{A.horizon}{" "}
                <select name="horizon" defaultValue={horizon} className="input" data-testid="cf-horizon">
                  {HORIZONS.map((h) => <option key={h} value={h}>{hLabel[h]}</option>)}
                </select>
              </label>
              <button className="btn-secondary" type="submit">{A.show}</button>
            </form>
          </div>
          <p className={`chip ${cf.status === "shortfall" ? "bg-danger-soft text-danger" : "bg-surface-2"}`}>{cf.status === "shortfall" ? A.shortfall : A.ok}</p>
          <p className="text-sm" data-testid="cf-summary">{locale === "ar" ? cf.summaryAr : cf.summaryEn}</p>
          {cf.status === "shortfall" && (
            <div className="grid gap-3 sm:grid-cols-2 text-sm">
              <div>
                <h3 className="font-medium">{A.causes}</h3>
                <ul className="divide-y divide-border" data-testid="cf-causes">
                  {cf.causes.slice(0, 10).map((c, i) => (
                    <li key={i} className="flex justify-between gap-2 py-1">
                      <span>{c.label} <span className="text-xs text-muted">{c.date}{c.overdue ? ` · ${A.overdue}` : ""}</span></span>
                      <span dir="ltr" className="tabular text-danger">−{c.amount}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="font-medium">{A.inflows}</h3>
                <ul className="divide-y divide-border">
                  {cf.inflowsBefore.slice(0, 10).map((c, i) => (
                    <li key={i} className="flex justify-between gap-2 py-1">
                      <span>{c.label} <span className="text-xs text-muted">{c.date}</span></span>
                      <span dir="ltr" className="tabular text-success">+{c.amount}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          <details className="text-xs text-muted">
            <summary>{A.assumptions}</summary>
            <ul className="list-disc ps-5">{cf.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
          </details>
        </section>
      )}

      {canReports && <DebtGuidance t={t.p5} workspaceId={ws} />}

      {goals && (
        <section className="card space-y-3 p-4" data-testid="goal-coaching">
          <h2 className="font-semibold">{A.goals}</h2>
          <p className="text-xs text-muted">{goals.note}</p>
          {goals.goals.length === 0 ? (
            <p className="text-sm text-muted">{A.noGoals}</p>
          ) : (
            <ul className="space-y-3">
              {goals.goals.map((g) => (
                <li key={g.goalId} className="rounded-lg border border-border p-3 text-sm" data-testid="coach-goal" data-status={g.status}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{g.name}</span>
                    <span className={`chip ${g.status === "behind" ? "bg-danger-soft text-danger" : "bg-surface-2"}`}>{A.status[g.status]}</span>
                  </div>
                  <p className="text-xs text-muted">
                    <span dir="ltr" className="tabular">{g.saved} / {g.target} {g.currency}</span>
                    {g.dueDate && <> · {g.dueDate}</>}
                    {" · "}{A.pace}: <span dir="ltr" className="tabular">{g.recentMonthlyPace}</span>
                    {g.requiredMonthly && <> · {A.required}: <span dir="ltr" className="tabular">{g.requiredMonthly}</span></>}
                    {g.projectedDate && <> · {A.projected}: {g.projectedDate}</>}
                  </p>
                  {g.options.length > 0 && <ul className="mt-1 list-disc ps-5" data-testid="coach-options">{g.options.map((o) => <li key={o.type}>{o.text}</li>)}</ul>}
                </li>
              ))}
            </ul>
          )}
          {goals.tradeOff && <p className="text-sm" data-testid="coach-tradeoff">{A.surplus}: <span dir="ltr" className="tabular">{goals.averageMonthlySurplus}</span> — {goals.tradeOff}</p>}
        </section>
      )}

      {mr && (
        <section className="card space-y-3 p-4" data-testid="merchant-report">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{A.merchants}</h2>
            <form method="get" className="flex flex-wrap items-end gap-2 text-sm">
              <input type="hidden" name="horizon" value={horizon} />
              <label>{A.from} <input className="input" type="date" name="from" defaultValue={from} data-testid="mr-from" /></label>
              <label>{A.to} <input className="input" type="date" name="to" defaultValue={to} data-testid="mr-to" /></label>
              <button className="btn-secondary" type="submit" data-testid="mr-submit">{A.show}</button>
            </form>
          </div>
          <p className="text-xs text-muted">{mr.basis}</p>
          {mr.rows.length === 0 ? (
            <p className="text-sm text-muted">{A.noSpend}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="mr-table">
                <thead>
                  <tr className="text-start text-xs text-muted">
                    <th className="p-1 text-start">{A.rank}</th>
                    <th className="p-1 text-start">{A.merchant}</th>
                    <th className="p-1 text-end">{A.net}</th>
                    <th className="p-1 text-end">{A.count}</th>
                    <th className="p-1 text-end">{A.refunds}</th>
                    <th className="p-1 text-end">{A.share}</th>
                  </tr>
                </thead>
                <tbody>
                  {mr.rows.map((r) => (
                    <tr key={r.rank} className="border-t border-border align-top" data-testid="mr-row">
                      <td className="p-1 tabular">{r.rank}</td>
                      <td className="p-1">
                        <span className="font-medium" data-testid="mr-name">{r.name ?? "—"}</span>
                        {!r.listed && <span className="ms-1 text-xs text-muted">({A.unlisted})</span>}
                        {r.spellings.length > 0 && <div className="text-xs text-muted" dir="auto">{r.spellings.map((s) => `${s.text} ×${s.count}`).join(" · ")}</div>}
                      </td>
                      <td className="p-1 text-end tabular" dir="ltr" data-testid="mr-net">{r.net}</td>
                      <td className="p-1 text-end tabular" data-testid="mr-count">{r.count}</td>
                      <td className="p-1 text-end tabular" dir="ltr">{r.refunds}</td>
                      <td className="p-1 text-end tabular" dir="ltr">{r.sharePercent ?? "—"}%</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-border font-medium">
                    <td className="p-1" colSpan={2}>{A.total} ({mr.currency})</td>
                    <td className="p-1 text-end tabular" dir="ltr" data-testid="mr-total">{mr.total}</td>
                    <td colSpan={3} />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
