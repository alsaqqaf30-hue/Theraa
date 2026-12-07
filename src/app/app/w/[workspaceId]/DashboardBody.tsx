import Link from "next/link";
import { CustomizePanel, MaskToggle } from "@/components/capture/DashboardUI";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import type { WorkspaceContext } from "@/server/authz/workspace-access";
import { dashboard, PRESETS, type Preset, type WidgetId } from "@/server/services/dashboard";

type SP = Record<string, string | undefined>;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Main dashboard (M01). Server-rendered; every number comes from the dashboard service. */
export async function DashboardBody({ ctx, workspaceId, sp }: { ctx: WorkspaceContext; workspaceId: string; sp: SP }) {
  const { locale, t } = await getI18n();
  const D = t.p5.dashboard;
  if (!ctx.permissions.has("reports:read")) return <p className="card p-4 text-sm" data-testid="dash-no-permission">{t.p5.forecast.noPermission}</p>;
  const custom = sp.from && sp.to && DATE.test(sp.from) && DATE.test(sp.to);
  const preset = (PRESETS as readonly string[]).includes(sp.preset ?? "") ? (sp.preset as Preset) : undefined;
  const asOf = sp.asOf && DATE.test(sp.asOf) ? sp.asOf : undefined;
  let error: string | null = null;
  let d: Awaited<ReturnType<typeof dashboard>>;
  try {
    d = await dashboard(ctx, custom ? { from: sp.from, to: sp.to } : { preset, asOf });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    d = await dashboard(ctx, {});
  }
  const mask = d.prefs.mask;
  const m = (v: string) => (mask ? D.masked : v);
  const name = (x: { nameAr: string; nameEn: string }) => (locale === "ar" ? x.nameAr : x.nameEn);
  const pct = (v: string | null) => (v === null ? D.na : `${v}%`);
  const base = `/app/w/${workspaceId}`;
  const drill = (categoryId: string) => `${base}/transactions?${new URLSearchParams({ categoryId, from: d.range.from, to: d.range.to })}`;
  const maxBar = d.trend.reduce((mx, r) => (r.incomeMinor > mx ? r.incomeMinor : r.expenseMinor > mx ? r.expenseMinor : mx), 1n);
  const h = (v: bigint) => Math.max(v > 0n ? 2 : 0, Number((v * 100n) / maxBar));

  const widgets: Record<WidgetId, React.ReactNode> = {
    summary: (
      <section aria-labelledby="w-summary" className="card p-5" data-testid="w-summary">
        <h2 id="w-summary" className="mb-3 font-semibold">{D.widgets.summary}</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {([[D.income, m(d.summary.income), "dash-income"], [D.expense, m(d.summary.expense), "dash-expense"], [D.savings, m(d.summary.savings), "dash-savings"], [D.expenseRatio, pct(d.summary.expenseRatio), "dash-ratio"], [D.savingsRate, pct(d.summary.savingsRate), "dash-rate"]] as const).map(([k, v, id]) => (
            <div key={id} className="rounded-xl border border-border p-4" data-testid="summary-tile">
              <p className="text-xs text-muted">{k}</p>
              <p className="mt-1 text-lg font-bold tabular" dir="ltr" data-testid={id}>{v}</p>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">{D.rule} · {d.currency}</p>
      </section>
    ),
    cash: (
      <section aria-labelledby="w-cash" className="card overflow-x-auto p-5 text-sm" data-testid="w-cash">
        <h2 id="w-cash" className="mb-3 font-semibold">{D.widgets.cash}</h2>
        <div className="mb-3 grid grid-cols-3 gap-3">
          {([[D.cleared, d.cash.cleared, "dash-cleared"], [D.pending, d.cash.pending, "dash-pending"], [D.projected, d.cash.projected, "dash-projected"]] as const).map(([k, v, id]) => (
            <div key={id} className="rounded-xl border border-border p-3"><p className="text-xs text-muted">{k}</p><p className="font-bold tabular" dir="ltr" data-testid={id}>{m(v)} {d.currency}</p></div>
          ))}
        </div>
        {d.cash.accounts.length === 0 ? <p className="text-muted">{D.noAccounts}</p> : (
          <table className="w-full">
            <thead><tr className="text-xs text-muted"><th className="text-start">{D.account}</th><th className="text-end">{D.cleared}</th><th className="text-end">{D.pending}</th><th className="text-end">{D.projected}</th></tr></thead>
            <tbody>
              {d.cash.accounts.map((a) => (
                <tr key={a.id} data-testid="dash-cash-row">
                  <td>{a.name}{!a.inTotal && <span className="ms-1 text-xs text-muted">({a.currency}, {D.notInTotal})</span>}</td>
                  <td className="text-end tabular"><span dir="ltr">{m(a.cleared)}</span></td><td className="text-end tabular"><span dir="ltr">{m(a.pending)}</span></td><td className="text-end tabular"><span dir="ltr">{m(a.projected)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    ),
    upcoming: (
      <section aria-labelledby="w-up" className="card p-5 text-sm" data-testid="w-upcoming">
        <h2 id="w-up" className="mb-1 font-semibold">{D.widgets.upcoming}</h2>
        <p className="mb-3 text-xs text-muted">{D.upcomingNote}</p>
        {d.upcoming.length === 0 ? <p className="text-muted">{D.noUpcoming}</p> : (
          <ul className="divide-y divide-border">
            {d.upcoming.map((u) => (
              <li key={`${u.source}-${u.id}-${u.date}-${u.name}`} className="flex items-center justify-between gap-3 py-2" data-testid="dash-upcoming-row">
                <span><span className="chip me-2 bg-surface-2">{D.sources[u.source]}</span>{u.name}{u.overdue && <span className="ms-2 text-xs text-danger">{D.overdue}</span>}</span>
                <span className="tabular" dir="ltr">{u.date} · {m(u.amount)} {u.currency}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    ),
    trend: (
      <section aria-labelledby="w-trend" className="card p-5 text-sm" data-testid="w-trend">
        <h2 id="w-trend" className="mb-3 font-semibold">{D.widgets.trend}</h2>
        <div className="flex h-40 items-end gap-2 overflow-x-auto" role="img" aria-label={D.chartLabel} data-testid="dash-trend-chart">
          {d.trend.map((r) => (
            <div key={r.month} className="flex min-w-10 flex-1 flex-col items-center gap-1" data-testid="dash-trend-bucket">
              <div className="flex h-32 w-full items-end justify-center gap-0.5">
                <span tabIndex={0} title={`${r.month} · ${D.income}: ${m(r.income)}`} className="w-3 rounded-t bg-success" style={{ height: `${mask ? 0 : h(r.incomeMinor)}%` }} />
                <span tabIndex={0} title={`${r.month} · ${D.expense}: ${m(r.expense)}`} className="w-3 rounded-t bg-danger" style={{ height: `${mask ? 0 : h(r.expenseMinor)}%` }} />
              </div>
              <span className="text-[10px] text-muted" dir="ltr">{r.month}</span>
            </div>
          ))}
        </div>
        <table className="mt-3 w-full text-xs">
          <caption className="sr-only">{D.chartLabel}</caption>
          <thead><tr className="text-muted"><th className="text-start">{D.month}</th><th className="text-end">{D.income}</th><th className="text-end">{D.expense}</th><th className="text-end">{D.savings}</th></tr></thead>
          <tbody>{d.trend.map((r) => <tr key={r.month}><td><span dir="ltr">{r.month}</span></td><td className="text-end tabular"><span dir="ltr">{m(r.income)}</span></td><td className="text-end tabular"><span dir="ltr">{m(r.expense)}</span></td><td className="text-end tabular"><span dir="ltr">{m(r.savings)}</span></td></tr>)}</tbody>
        </table>
      </section>
    ),
    categories: (
      <section aria-labelledby="w-cat" className="card overflow-x-auto p-5 text-sm" data-testid="w-categories">
        <h2 id="w-cat" className="mb-3 font-semibold">{D.widgets.categories}</h2>
        {d.categories.length === 0 ? <p className="text-muted">{D.noCategories}</p> : (
          <table className="w-full">
            <thead><tr className="text-xs text-muted"><th className="text-start">{D.category}</th><th className="text-end">{D.total}</th><th className="text-end">{D.share}</th><th className="text-end">{D.monthlyAvg}</th><th className="text-end">{D.count}</th></tr></thead>
            <tbody>
              {d.categories.map((c) => (
                <tr key={c.categoryId} data-testid="dash-cat-row">
                  <td><Link href={drill(c.categoryId)} className="text-accent-ink underline" data-testid="dash-cat-link">{name(c)}</Link></td>
                  <td className="text-end tabular"><span dir="ltr">{m(c.total)}</span></td><td className="text-end tabular"><span dir="ltr">{pct(c.share)}</span></td><td className="text-end tabular"><span dir="ltr">{m(c.monthlyAverage)}</span></td><td className="text-end">{c.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    ),
    budgets: d.budgets === null ? null : (
      <section aria-labelledby="w-bud" className="card p-5 text-sm" data-testid="w-budgets">
        <h2 id="w-bud" className="mb-3 font-semibold">{D.widgets.budgets}</h2>
        {d.budgets.length === 0 ? <p className="text-muted">{D.noBudgets}</p> : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {d.budgets.map((b) => (
              <div key={b.categoryId} className="rounded-xl border border-border p-3" data-testid="dash-budget-tile">
                <p className="font-medium">{name(b)}</p>
                <p className="text-xs text-muted">{D.budget}: <span dir="ltr">{m(b.budget)}</span> · {D.actual}: <span dir="ltr">{m(b.actual)}</span></p>
                <p className={`mt-1 font-semibold ${b.over ? "text-danger" : "text-success"}`} data-testid="dash-budget-variance">{fmt(b.over ? D.over : D.under, { amount: m(b.variance) })}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    ),
  };

  return (
    <div className="space-y-4" data-testid="dashboard">
      <div className="card space-y-3 p-4 text-sm">
        <div className="flex items-center gap-2">
          <div className="-mx-1 flex flex-1 gap-2 overflow-x-auto px-1 pb-1">
            {PRESETS.map((p) => (
              <Link key={p} href={`?preset=${p}`} className={`chip shrink-0 ${!custom && d.range.preset === p ? "bg-accent text-white" : "bg-surface-2"}`} aria-current={!custom && d.range.preset === p ? "true" : undefined} data-testid={`dash-p-${p}`}>{D.presets[p]}</Link>
            ))}
          </div>
          <MaskToggle t={t.p5} workspaceId={workspaceId} mask={mask} />
        </div>
        <details open={!!custom}>
          <summary className="cursor-pointer text-xs text-muted">{D.customRange}</summary>
          <form method="get" className="mt-2 flex flex-wrap items-end gap-2">
            <label>{D.from}<input name="from" type="date" dir="ltr" defaultValue={custom ? sp.from : ""} className="field-input" data-testid="dash-from" /></label>
            <label>{D.to}<input name="to" type="date" dir="ltr" defaultValue={custom ? sp.to : ""} className="field-input" data-testid="dash-to" /></label>
            <button className="btn-secondary" type="submit" data-testid="dash-show">{D.show}</button>
          </form>
        </details>
      </div>
      <p className="text-xs text-muted" data-testid="dash-range" dir="auto">{fmt(D.range, { from: d.range.from, to: d.range.to })}</p>
      {error && <p className="card p-3 text-sm text-danger" role="alert" data-testid="dash-error">{error}</p>}
      {d.prefs.order.filter((w) => !d.prefs.hidden.includes(w)).map((w) => widgets[w] && <div key={w}>{widgets[w]}</div>)}
      <CustomizePanel t={t.p5} workspaceId={workspaceId} order={d.prefs.order} hidden={d.prefs.hidden} />
    </div>
  );
}
