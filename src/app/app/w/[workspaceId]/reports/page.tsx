import Link from "next/link";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { addDays, todayIn } from "@/lib/capture/parse";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { Money, isCurrencyCode } from "@/lib/money";
import { listDrafts } from "@/server/services/capture";
import { listAccounts, periodSummary, workspaceMoneySettings, type CategoryTotal } from "@/server/services/ledger";
import { analytics, balanceSheetComparison, budgetVariance, cashFlowStatement, comparePeriods, listViews, netWorthHistory, tagReport } from "@/server/services/reports";
import { SavedViews } from "@/components/capture/ReportViewsUI";
import { BASE_PATH } from "@/lib/base-path";
import { getPageWorkspace } from "../access";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function ReportsPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ from?: string; to?: string; compareFrom?: string; compareTo?: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ locale, t }, sp, settings] = await Promise.all([getI18n(), searchParams, workspaceMoneySettings(ctx)]);
  const p5 = t.p5;
  if (!ctx.permissions.has("reports:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={p5.reports.title} />
        <p className="card p-4 text-sm" data-testid="no-access">{t.ops.noAccess}</p>
      </div>
    );
  }
  const today = todayIn(settings.timezone);
  const monthStart = `${today.slice(0, 7)}-01`;
  const prevEnd = addDays(monthStart, -1);
  let from = sp.from && DATE.test(sp.from) ? sp.from : monthStart;
  let to = sp.to && DATE.test(sp.to) ? sp.to : today;
  if (from > to) [from, to] = [to, from];
  const cmpFrom = sp.compareFrom && DATE.test(sp.compareFrom) ? sp.compareFrom : null;
  const cmpTo = sp.compareTo && DATE.test(sp.compareTo) ? sp.compareTo : null;
  const hasCmp = !!cmpFrom && !!cmpTo && cmpFrom <= cmpTo;
  const [s, accounts, drafts, an, cmp, bv, tags, cf, bs, nwh, views] = await Promise.all([
    periodSummary(ctx, from, to),
    listAccounts(ctx),
    listDrafts(ctx),
    analytics(ctx, from, to),
    hasCmp ? comparePeriods(ctx, { from, to }, { from: cmpFrom!, to: cmpTo! }) : Promise.resolve(null),
    budgetVariance(ctx, to.slice(0, 7)),
    tagReport(ctx, from, to),
    cashFlowStatement(ctx, from, to),
    balanceSheetComparison(ctx, addDays(from, -1), to),
    netWorthHistory(ctx, addDays(to, -330), to),
    listViews(ctx),
  ]);
  const A = p5.analytics;
  const pct = (v: string | null) => (v === null ? A.na : `${v}%`);
  const txLink = (categoryId: string) => `/app/w/${ctx.tenantId}/transactions?categoryId=${categoryId}&from=${from}&to=${to}`;
  const maxMonthly = an.monthly.reduce((mx, r) => (r.incomeMinor > mx ? r.incomeMinor : r.expenseMinor > mx ? r.expenseMinor : mx), 1n);
  const current: Record<string, string> = { from, to, ...(hasCmp ? { compareFrom: cmpFrom!, compareTo: cmpTo! } : {}) };
  const m = (minor: bigint, cur = s.currency) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur).format(locale) : String(minor));
  const name = (c: CategoryTotal) => (locale === "ar" ? c.nameAr : c.nameEn);
  const base = `/app/w/${ctx.tenantId}/reports`;
  const presets = [
    { label: p5.reports.thisMonth, from: monthStart, to: today },
    { label: p5.reports.lastMonth, from: `${prevEnd.slice(0, 7)}-01`, to: prevEnd },
    { label: p5.reports.last7, from: addDays(today, -6), to: today },
  ];
  const table = (rows: CategoryTotal[], total: bigint, testid: string) =>
    rows.length === 0 ? (
      <p className="text-sm text-muted">{p5.reports.none}</p>
    ) : (
      <ul className="space-y-3" data-testid={testid}>
        {rows.map((r) => {
          const pct = total > 0n ? Number((r.totalMinor * 100n) / total) : 0;
          return (
            <li key={r.categoryId} data-testid="report-row" data-category={name(r)}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <Link href={txLink(r.categoryId)} className="hover:underline" data-testid="report-cat-link">{name(r)} <span className="text-xs text-muted">({r.count})</span></Link>
                <span className="tabular font-semibold" data-testid="report-amount">{m(r.totalMinor)}</span>
              </div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(pct, 1)}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
    );
  return (
    <div className="space-y-6" data-testid="reports-page" data-from={from} data-to={to}>
      <PageHeader title={p5.reports.title} subtitle={p5.reports.subtitle} />
      <form method="get" className="card flex flex-wrap items-end gap-3 p-4 sm:p-5">
        <div>
          <label htmlFor="from" className="field-label">{p5.reports.from}</label>
          <input id="from" name="from" type="date" defaultValue={from} dir="ltr" className="field-input text-start" />
        </div>
        <div>
          <label htmlFor="to" className="field-label">{p5.reports.to}</label>
          <input id="to" name="to" type="date" defaultValue={to} dir="ltr" className="field-input text-start" />
        </div>
        <button type="submit" className="btn-secondary">{p5.reports.show}</button>
        <div className="flex flex-wrap gap-2">
          {presets.map((p) => (
            <Link key={p.label} href={`${base}?from=${p.from}&to=${p.to}`} className="chip bg-surface-2 text-ink">{p.label}</Link>
          ))}
        </div>
      </form>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { k: p5.reports.expense, v: m(s.expenseMinor), id: "tile-expense" },
          { k: p5.reports.income, v: m(s.incomeMinor), id: "tile-income" },
          { k: p5.reports.net, v: m(s.netMinor < 0n ? -s.netMinor : s.netMinor), id: "tile-net", neg: s.netMinor < 0n },
          { k: p5.reports.count, v: String(s.postedCount), id: "tile-count" },
        ].map((x) => (
          <div key={x.id} className="card p-4" data-testid={x.id}>
            <p className="text-xs text-muted">{x.k}</p>
            <p className={`tabular mt-1 text-lg font-bold ${x.neg ? "text-danger" : ""}`}>{x.neg ? "−" : ""}{x.v}</p>
          </div>
        ))}
      </div>
      {drafts.length > 0 && <p className="text-sm text-accent-ink" data-testid="report-drafts-note">{fmt(p5.reports.drafts, { count: drafts.length })}</p>}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card p-5 sm:p-6">
          <h2 className="mb-4 text-base font-semibold">{p5.reports.byCategory}</h2>
          {table(s.expenseByCategory, s.expenseMinor, "report-expense")}
        </section>
        <section className="card p-5 sm:p-6">
          <h2 className="mb-4 text-base font-semibold">{p5.reports.incomeByCategory}</h2>
          {table(s.incomeByCategory, s.incomeMinor, "report-income")}
          <h2 className="mb-3 mt-6 text-base font-semibold">{p5.reports.balances}</h2>
          <ul className="divide-y divide-border text-sm">
            {accounts.map((a) => (
              <li key={a.id} className="flex justify-between py-2">
                <span>{a.name}{a.isLiability ? ` (${p5.accounts.owed})` : ""}</span>
                <span className="tabular font-medium">{a.balanceMinor === null ? "—" : m(a.balanceMinor, a.currency)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <section className="space-y-4" data-testid="analytics">
        <h2 className="text-lg font-semibold">{A.title}</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 text-sm">
          <div className="card p-4"><p className="text-xs text-muted">{A.ratio}</p><p className="mt-1 font-bold" data-testid="an-ratio">{pct(an.expenseRatio)}</p></div>
          <div className="card p-4"><p className="text-xs text-muted">{A.savingsRate}</p><p className="mt-1 font-bold">{pct(an.savingsRate)}</p></div>
          <div className="card p-4"><p className="text-xs text-muted">{fmt(A.monthlyAvg, { months: an.months })}</p><p className="mt-1 font-bold">{an.expenseMonthlyAverage} / {an.incomeMonthlyAverage}</p></div>
          <div className="card p-4"><p className="text-xs text-muted">{A.goalContributions}</p><p className="mt-1 font-bold">{an.goalContributions}</p></div>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="card p-4 text-sm" data-testid="an-monthly">
            <h3 className="mb-2 font-semibold">{A.monthly}</h3>
            <ul className="space-y-2">
              {an.monthly.map((r) => (
                <li key={r.month} data-testid="an-month" data-month={r.month}>
                  <div className="flex justify-between"><span>{r.month}</span><span className="tabular">{r.income} / {r.expense} / {r.savings}</span></div>
                  <div className="mt-1 h-1.5 rounded-full bg-success/70" style={{ width: `${Number((r.incomeMinor * 100n) / maxMonthly)}%` }} aria-hidden />
                  <div className="mt-0.5 h-1.5 rounded-full bg-danger/70" style={{ width: `${Number((r.expenseMinor * 100n) / maxMonthly)}%` }} aria-hidden />
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted">{p5.reports.income} / {p5.reports.expense} / {A.surplus}</p>
          </section>
          <section className="card p-4 text-sm" data-testid="an-waterfall">
            <h3 className="mb-2 font-semibold">{A.waterfall}</h3>
            <table className="w-full">
              <tbody>
                {an.waterfall.map((w, i) => (
                  <tr key={i} className={w.label === "surplus" ? "font-semibold" : ""}>
                    <td>{locale === "ar" ? w.nameAr : w.nameEn}</td>
                    <td className="tabular text-end">{w.amount}</td>
                    <td className="tabular text-end text-muted" data-testid="an-waterfall-running">{w.runningTotal}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-xs" data-testid="an-daily">{A.daily}: {fmt(A.dailyDetail, { avg: an.daily.average, days: an.daily.days, wd: an.daily.weekdayAverage, we: an.daily.weekendAverage ?? A.na })}</p>
          </section>
        </div>
        <form method="get" className="card flex flex-wrap items-end gap-3 p-4 text-sm" data-testid="an-compare-form">
          <input type="hidden" name="from" value={from} />
          <input type="hidden" name="to" value={to} />
          <span className="font-semibold">{A.compare}</span>
          <label>{A.compareFrom}<input name="compareFrom" type="date" dir="ltr" defaultValue={cmpFrom ?? ""} className="field-input" data-testid="an-cmp-from" /></label>
          <label>{A.compareTo}<input name="compareTo" type="date" dir="ltr" defaultValue={cmpTo ?? ""} className="field-input" data-testid="an-cmp-to" /></label>
          <button className="btn-secondary" type="submit" data-testid="an-cmp-show">{p5.reports.show}</button>
        </form>
        {cmp && (
          <section className="card overflow-x-auto p-4 text-sm" data-testid="an-compare">
            <table className="w-full">
              <thead><tr><th className="text-start">-</th><th className="text-end">{cmp.a.from} → {cmp.a.to}</th><th className="text-end">{cmp.b.from} → {cmp.b.to}</th><th className="text-end">{A.change}</th><th className="text-end">%</th></tr></thead>
              <tbody>
                {([[p5.reports.income, cmp.income], [p5.reports.expense, cmp.expense], [A.surplus, cmp.surplus]] as const).map(([k, r]) => (
                  <tr key={k} className="font-semibold"><td>{k}</td><td className="text-end">{r.a}</td><td className="text-end">{r.b}</td><td className="text-end" data-testid="an-cmp-change">{r.change}</td><td className="text-end">{pct(r.changePercent)}</td></tr>
                ))}
                {cmp.expenseByCategory.map((r) => (
                  <tr key={r.categoryId}><td>{locale === "ar" ? r.nameAr : r.nameEn}</td><td className="text-end">{r.a}</td><td className="text-end">{r.b}</td><td className="text-end">{r.change}</td><td className="text-end">{pct(r.changePercent)}</td></tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {bv.rows.length > 0 && (
          <section className="card overflow-x-auto p-4 text-sm" data-testid="an-budget">
            <h3 className="mb-2 font-semibold">{fmt(A.budgetVariance, { month: bv.month })}</h3>
            <table className="w-full">
              <thead><tr><th className="text-start">-</th><th className="text-end">{A.target}</th><th className="text-end">{A.actual}</th><th className="text-end">{A.variance}</th><th className="text-end">%</th><th className="text-end">{A.utilization}</th></tr></thead>
              <tbody>
                {[...bv.rows.map((r) => ({ k: locale === "ar" ? r.nameAr : r.nameEn, ...r })), { k: p5.reports.net, categoryId: "total", ...bv.total }].map((r) => (
                  <tr key={r.categoryId}><td>{r.k}</td><td className="text-end">{r.target}</td><td className="text-end">{r.actual}</td><td className="text-end">{r.variance}</td><td className="text-end">{pct(r.variancePercent)}</td><td className="text-end">{pct(r.utilization)}</td></tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="card p-4 text-sm" data-testid="an-cashflow">
            <h3 className="mb-2 font-semibold">{A.cashFlow}</h3>
            <table className="w-full">
              <tbody>
                {([[A.opening, cf.opening], [A.operating, cf.operating], [A.investing, cf.investing], [A.financing, cf.financing], [A.setup, cf.openingBalancesEntered], [A.closing, cf.closing]] as const).map(([k, v]) => (
                  <tr key={k}><td>{k}</td><td className="tabular text-end">{v}</td></tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-muted">{cf.reconciles ? "✓ " : "⚠ "}{cf.note}</p>
          </section>
          {tags.rows.some((r) => r.tag) && (
            <section className="card p-4 text-sm" data-testid="an-tags">
              <h3 className="mb-2 font-semibold">{A.tags}</h3>
              <table className="w-full">
                <thead><tr><th className="text-start">-</th><th className="text-end">{A.revenue}</th><th className="text-end">{A.costs}</th><th className="text-end">{A.margin}</th></tr></thead>
                <tbody>
                  {tags.rows.map((r) => <tr key={r.tag ?? "-"}><td>{r.tag ?? A.untagged}</td><td className="text-end">{r.revenue}</td><td className="text-end">{r.costs}</td><td className="text-end">{r.margin}</td></tr>)}
                </tbody>
              </table>
            </section>
          )}
        </div>
        <details className="card p-4 text-sm" data-testid="an-balance-sheet">
          <summary className="cursor-pointer font-semibold">{A.balanceSheet} ({bs.a} → {bs.b})</summary>
          <table className="mt-2 w-full">
            <thead><tr><th className="text-start">-</th><th className="text-end">{bs.a}</th><th className="text-end">{bs.b}</th><th className="text-end">{A.change}</th></tr></thead>
            <tbody>
              {([[A.assets, bs.assets], [A.liabilities, bs.liabilities], [A.equity, bs.equity]] as const).map(([k, r]) => (
                <tr key={k} className="font-semibold"><td>{k}</td><td className="text-end">{r.a}</td><td className="text-end">{r.b}</td><td className="text-end">{r.change}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted">{bs.note}</p>
        </details>
        <details className="card p-4 text-sm" data-testid="an-networth">
          <summary className="cursor-pointer font-semibold">{A.netWorthHistory}</summary>
          <ul className="mt-2 space-y-1">
            {nwh.points.map((p) => <li key={p.date} className="flex justify-between"><span>{p.date}</span><span className="tabular">{p.netWorth}{p.staleValuations ? ` · ${p.staleValuations} ${A.staleNote}` : ""}</span></li>)}
          </ul>
        </details>
        <SavedViews t={p5} workspaceId={ctx.tenantId} base={base} current={current} views={views.map((v) => ({ id: v.id, name: v.name, params: v.params }))} />
        {ctx.permissions.has("data:export") && (
          <a className="btn-secondary inline-block" href={`${BASE_PATH}/api/v1/workspaces/${ctx.tenantId}/reports/export?from=${from}&to=${to}`} data-testid="report-export">{A.export}</a>
        )}
      </section>
      <p className="max-w-prose text-xs text-muted">{p5.reports.rule}</p>
    </div>
  );
}
