import { Briefcase, CheckCircle2, Circle, User } from "lucide-react";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { getWorkspaceDetail, listCategories, listLedgerAccounts } from "@/server/services/workspaces";
import { getPageWorkspace } from "./access";

export default async function WorkspaceOverview({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ locale, t }, ws, ledger, cats] = await Promise.all([getI18n(), getWorkspaceDetail(ctx), listLedgerAccounts(ctx), listCategories(ctx)]);
  const created = new Intl.DateTimeFormat(locale === "ar" ? "ar-AE" : "en-AE", { dateStyle: "medium", timeZone: ws.timezone }).format(new Date(ws.createdAt));
  const isBiz = ws.kind === "business";
  const steps = [
    { done: true, label: t.workspace.setupWorkspace },
    { done: true, label: fmt(t.workspace.setupLedger, { count: ledger.length }) },
    { done: true, label: fmt(t.workspace.setupCategories, { count: cats.length }) },
    { done: false, label: t.workspace.setupAccounts, cp: "B" },
    { done: false, label: t.workspace.setupTransactions, cp: "B" },
    { done: false, label: t.workspace.setupDashboard, cp: "C" },
  ];
  const facts = [
    { k: t.workspace.baseCurrency, v: ws.baseCurrency },
    { k: t.workspace.timezone, v: ws.timezone },
    { k: t.workspace.fiscalYearStart, v: t.months[ws.fiscalYearStartMonth - 1] },
    { k: t.workspace.role, v: t.workspace.roles[ctx.role] },
    { k: t.workspace.created, v: created },
  ];
  return (
    <div className="space-y-6" data-testid="workspace-overview" data-workspace-kind={ws.kind}>
      <header className="flex flex-wrap items-center gap-4">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-brand text-gold">
          {isBiz ? <Briefcase className="size-6" aria-hidden /> : <User className="size-6" aria-hidden />}
        </span>
        <div className="min-w-0">
          <span className={`chip ${isBiz ? "bg-accent-soft text-accent-ink" : "bg-surface-2 text-muted"}`}>{isBiz ? t.workspace.businessBadge : t.workspace.personalBadge}</span>
          <h1 className="mt-1 truncate text-2xl font-bold tracking-tight sm:text-[28px]" data-testid="workspace-title">{ws.displayName}</h1>
          {ws.business && ws.business.legalName !== ws.displayName && <p className="text-sm text-muted">{ws.business.legalName}</p>}
        </div>
      </header>

      <section aria-labelledby="summary-h" className="card p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 id="summary-h" className="text-base font-semibold">{t.workspace.dashboardTitle}</h2>
          <span className="chip bg-accent-soft text-accent-ink">{t.common.notAvailableYet} · {t.common.checkpoint} C</span>
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Object.values(t.workspace.tiles).map((label) => (
            <div key={label} className="rounded-xl border border-dashed border-border-strong p-4" data-testid="summary-tile">
              <p className="text-xs font-medium text-muted">{label}</p>
              <p className="mt-2 text-lg font-semibold text-muted" aria-label={t.common.notAvailableYet}>—</p>
            </div>
          ))}
        </div>
        <p className="mt-4 text-xs text-muted">{t.workspace.dashboardNotice}</p>
      </section>

      <div className="grid gap-6 lg:grid-cols-5">
        <section aria-labelledby="setup-h" className="card p-5 sm:p-6 lg:col-span-3">
          <h2 id="setup-h" className="mb-4 text-base font-semibold">{t.workspace.setupTitle}</h2>
          <ol className="space-y-3">
            {steps.map((s) => (
              <li key={s.label} className="flex items-center gap-3 text-sm">
                {s.done ? <CheckCircle2 className="size-5 shrink-0 text-success" aria-hidden /> : <Circle className="size-5 shrink-0 text-border-strong" aria-hidden />}
                <span className={s.done ? "" : "text-muted"}>{s.label}</span>
                {s.cp && <span className="chip ms-auto bg-surface-2 text-muted">{t.common.checkpoint} {s.cp}</span>}
              </li>
            ))}
          </ol>
        </section>
        <section aria-labelledby="facts-h" className="card p-5 sm:p-6 lg:col-span-2">
          <h2 id="facts-h" className="mb-4 text-base font-semibold">{t.nav.workspaceSettings}</h2>
          <dl className="divide-y divide-border text-sm">
            {facts.map((f) => (
              <div key={f.k} className="flex items-center justify-between gap-4 py-2.5">
                <dt className="text-muted">{f.k}</dt>
                <dd className="font-medium" dir="auto">{f.v}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}
