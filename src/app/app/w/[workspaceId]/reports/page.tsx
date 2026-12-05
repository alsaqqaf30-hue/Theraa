import Link from "next/link";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { addDays, todayIn } from "@/lib/capture/parse";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { Money, isCurrencyCode } from "@/lib/money";
import { listDrafts } from "@/server/services/capture";
import { listAccounts, periodSummary, workspaceMoneySettings, type CategoryTotal } from "@/server/services/ledger";
import { getPageWorkspace } from "../access";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function ReportsPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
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
  const [s, accounts, drafts] = await Promise.all([periodSummary(ctx, from, to), listAccounts(ctx), listDrafts(ctx)]);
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
                <span>{name(r)} <span className="text-xs text-muted">({r.count})</span></span>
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
      <p className="max-w-prose text-xs text-muted">{p5.reports.rule}</p>
    </div>
  );
}
