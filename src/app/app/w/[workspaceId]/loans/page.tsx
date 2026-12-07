import { LoanCard, LoanForm, PayoffCompare, type ClientLoan } from "@/components/capture/LoansUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { todayIn } from "@/lib/capture/parse";
import { getI18n } from "@/lib/i18n/server";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { debtMetrics, listLoans, type LoanView } from "@/server/services/loans";
import { getPageWorkspace } from "../access";

/** Plain, serializable fields only (no bigint) for the client card. */
const clientLoan = (l: LoanView): ClientLoan => ({
  id: l.id, direction: l.direction, counterparty: l.counterparty, currency: l.currency, principal: l.principal, outstanding: l.outstanding, annualRate: l.annualRate,
  termMonths: l.termMonths, state: l.state, risk: l.risk, overdueCount: l.overdueCount, reminders: l.reminders, cashAccountId: l.cashAccountId,
  nextDue: l.nextDue && { no: l.nextDue.no, dueDate: l.nextDue.dueDate, payment: l.nextDue.payment }, interestPaid: l.interestPaid, writtenOff: l.writtenOff,
  installments: l.installments.map((i) => ({ no: i.no, dueDate: i.dueDate, principal: i.principal, interest: i.interest, payment: i.payment, state: i.state, paidOn: i.paidOn })),
  history: l.history.map((h) => ({ id: h.id, kind: h.kind, date: h.date, installmentNo: h.installmentNo, principal: h.principal, interest: h.interest, balanceAfter: h.balanceAfter, note: h.note })),
});

export default async function LoansPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { t } = await getI18n();
  const L = t.p5.loans;
  if (!ctx.permissions.has("reports:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={L.title} />
        <p className="card p-4 text-sm">{L.noPermission}</p>
      </div>
    );
  }
  const canPost = ctx.permissions.has("transactions:post");
  const canManage = ctx.permissions.has("accounts:write");
  const [loans, settings, accounts, metrics] = await Promise.all([
    listLoans(ctx),
    workspaceMoneySettings(ctx),
    ctx.permissions.has("accounts:read") ? listAccounts(ctx) : Promise.resolve([]),
    debtMetrics(ctx),
  ]);
  const today = todayIn(settings.timezone);
  const accs = accounts.filter((a) => !a.isLiability && a.currency === settings.base).map((a) => ({ id: a.id, name: a.name, currency: a.currency }));
  const hasBorrowed = loans.some((l) => l.direction === "borrowed" && l.state === "active");
  return (
    <div className="space-y-6" data-testid="loans-page">
      <PageHeader title={L.title} subtitle={L.subtitle} />
      <section className="card grid gap-2 p-4 text-sm sm:grid-cols-2" data-testid="debt-metrics">
        <h2 className="font-semibold sm:col-span-2">{L.metricsTitle}</h2>
        <p>
          {L.paymentToIncome}: <strong data-testid="metric-pti">{metrics.paymentToIncome === null ? L.na : `${metrics.paymentToIncome}%`}</strong>
          <span className="block text-xs text-muted">{metrics.formulas.paymentToIncome}</span>
        </p>
        <p>
          {L.debtToIncome}: <strong>{metrics.debtToAnnualIncome === null ? L.na : `${metrics.debtToAnnualIncome}%`}</strong>
          <span className="block text-xs text-muted">{metrics.formulas.debtToAnnualIncome}</span>
        </p>
        <p className="text-xs text-muted sm:col-span-2">{metrics.scope.note} ({metrics.scope.from} – {metrics.scope.to})</p>
      </section>
      {loans.length === 0 ? <p className="card p-4 text-sm text-muted" data-testid="loans-empty">{L.empty}</p> : (
        <ul className="grid gap-3 lg:grid-cols-2" data-testid="loan-list">
          {loans.map((l) => <LoanCard key={l.id} t={t.p5} workspaceId={ctx.tenantId} loan={clientLoan(l)} accounts={accs} canPost={canPost} canManage={canManage} today={today} />)}
        </ul>
      )}
      {hasBorrowed && <PayoffCompare t={t.p5} workspaceId={ctx.tenantId} />}
      {canManage && canPost && <LoanForm t={t.p5} workspaceId={ctx.tenantId} baseCurrency={settings.base} accounts={accs} today={today} />}
    </div>
  );
}
