import { RecurringSuggestions } from "@/components/capture/AlertSettings";
import { CommitmentDeadlines, CommitmentForm, CommitmentStatusButtons, OccurrenceActions } from "@/components/capture/CommitmentsUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { Money, isCurrencyCode } from "@/lib/money";
import { listCommitments, upcomingOccurrences } from "@/server/services/commitments";
import { searchTransactions } from "@/server/services/ledger-ops";
import { detectRecurring } from "@/server/services/recurring";
import { getPageWorkspace } from "../access";
import { captureOptionsView } from "../capture-options";

const money = (minor: bigint, currency: string, locale: "ar" | "en") => (isCurrencyCode(currency) ? Money.ofMinor(minor, currency).format(locale) : `${minor} ${currency}`);
const stateTone: Record<string, string> = { overdue: "bg-danger-soft text-danger", paid: "bg-surface-2 text-success", drafted: "bg-accent-soft text-accent-ink", planned: "bg-surface-2 text-muted", skipped: "bg-surface-2 text-muted" };

export default async function CommitmentsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { locale, t } = await getI18n();
  const c = t.ops.commitments;
  if (!ctx.permissions.has("budgets:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={c.title} />
        <p className="card p-4 text-sm" data-testid="commitments-denied">{c.noPermission}</p>
      </div>
    );
  }
  const canManage = ctx.permissions.has("budgets:write");
  const canPrepare = ctx.permissions.has("transactions:write");
  const canRead = ctx.permissions.has("transactions:read");
  const [list, upcoming, options, recent, recurring] = await Promise.all([
    listCommitments(ctx),
    upcomingOccurrences(ctx),
    captureOptionsView(ctx, locale),
    canManage && canRead ? searchTransactions(ctx, { status: "posted", pageSize: 50 }) : Promise.resolve(null),
    canRead ? detectRecurring(ctx) : Promise.resolve([]),
  ]);
  const candidates = (kind: string) =>
    (recent?.items ?? [])
      .filter((x) => x.kind === kind)
      .map((x) => ({ id: x.id, label: `${x.date} · ${money(x.amountMinor, x.currency, locale)}${x.description ? ` · ${x.description}` : ""}` }));

  return (
    <div className="space-y-6" data-testid="commitments-page">
      <PageHeader title={c.title} />
      <p className="text-sm text-muted">{c.intro}</p>

      <section className="space-y-3" aria-labelledby="up-h">
        <h2 id="up-h" className="text-lg font-semibold">{c.upcoming}</h2>
        {upcoming.items.length === 0 ? (
          <p className="card p-4 text-sm text-muted" data-testid="upcoming-empty">{c.noUpcoming}</p>
        ) : (
          <ul className="card divide-y divide-border" data-testid="upcoming-list">
            {upcoming.items.map((o) => (
              <li key={`${o.commitmentId}-${o.dueDate}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 text-sm" data-testid="occurrence-row" data-state={o.state}>
                <span className="tabular w-24 text-muted" dir="ltr">{o.movedTo ?? o.dueDate}</span>
                <span className="min-w-0 flex-1 font-medium">
                  {o.name}
                  {o.movedTo && <span className="block text-xs font-normal text-muted" data-testid="occ-moved">{t.p5.deadlines.movedFrom.replace("{date}", o.dueDate)}</span>}
                </span>
                <span className="tabular font-semibold">{o.kind === "income" ? "+" : "−"}{o.amount} {o.currency}</span>
                <span className={`chip ${stateTone[o.state]}`} data-testid="occurrence-state">{c.states[o.state]}</span>
                <OccurrenceActions t={t.p5} ops={t.ops} workspaceId={ctx.tenantId} commitmentId={o.commitmentId} dueDate={o.dueDate} state={o.state} canPrepare={canPrepare} canManage={canManage} candidates={candidates(o.kind)} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="list-h">
        <h2 id="list-h" className="text-lg font-semibold">{c.list}</h2>
        {list.annualized.length > 0 && (
          <div className="card space-y-1 p-4 text-sm" data-testid="annualized">
            <p className="font-semibold">{c.annualized}</p>
            {list.annualized.map((a) => (
              <p key={a.currency} className="tabular">
                {a.expenseMinor > 0n && <span className="me-4">{fmt(c.annualExpense, { amount: money(a.expenseMinor, a.currency, locale) })}</span>}
                {a.incomeMinor > 0n && <span>{fmt(c.annualIncome, { amount: money(a.incomeMinor, a.currency, locale) })}</span>}
              </p>
            ))}
          </div>
        )}
        {list.items.length === 0 ? (
          <p className="card p-4 text-sm text-muted" data-testid="commitments-empty">{c.empty}</p>
        ) : (
          <ul className="card divide-y divide-border" data-testid="commitment-list">
            {list.items.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 text-sm" data-testid="commitment-row" data-status={x.status}>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{x.name}</span>
                  <span className="block text-xs text-muted">
                    {c.frequencies[x.frequency]}
                    {x.interval > 1 ? ` ×${x.interval}` : ""} · {x.amount} {x.currency}
                    {x.nextDue ? ` · ${fmt(c.nextDue, { date: x.nextDue })}` : ""}
                  </span>
                </span>
                <span className="chip bg-surface-2 text-muted">{c.status[x.status]}</span>
                {x.kind === "expense" && x.status !== "cancelled" && (
                  <CommitmentDeadlines t={t.p5} workspaceId={ctx.tenantId} id={x.id} trialEndsOn={x.trialEndsOn} cancelBy={x.cancelBy} canManage={canManage} />
                )}
                {canManage && <CommitmentStatusButtons t={t.p5} ops={t.ops} workspaceId={ctx.tenantId} id={x.id} status={x.status} />}
              </li>
            ))}
          </ul>
        )}
      </section>

      {canRead && <RecurringSuggestions t={t.p5} workspaceId={ctx.tenantId} items={recurring} canAdd={canManage} />}

      {canManage && <CommitmentForm t={t.p5} ops={t.ops} workspaceId={ctx.tenantId} options={options} today={upcoming.today} />}
    </div>
  );
}
