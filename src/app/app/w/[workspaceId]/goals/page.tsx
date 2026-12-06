import { FundingHelper, GoalCard, GoalForm } from "@/components/capture/GoalsUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { todayIn } from "@/lib/capture/parse";
import { getI18n } from "@/lib/i18n/server";
import { listGoals, type GoalView } from "@/server/services/goals";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { getPageWorkspace } from "../access";

/** Plain, serializable fields only (no bigint) for the client card. */
const clientGoal = (x: GoalView) => ({
  id: x.id, kind: x.kind, name: x.name, currency: x.currency, target: x.target, saved: x.saved, remaining: x.remaining, percent: x.percent,
  dueDate: x.dueDate, priority: x.priority, monthsLeft: x.monthsLeft, requiredMonthly: x.requiredMonthly, requiredWeekly: x.requiredWeekly,
  linkedAccountId: x.linkedAccountId, emergencyMonths: x.emergencyMonths, essentialMonthly: x.essentialMonthly, status: x.status,
});

export default async function GoalsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { t } = await getI18n();
  const g = t.p5.goals;
  if (!ctx.permissions.has("budgets:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={g.title} />
        <p className="card p-4 text-sm">{g.noPermission}</p>
      </div>
    );
  }
  const canManage = ctx.permissions.has("budgets:write");
  const [{ items, warnings }, settings, accounts] = await Promise.all([
    listGoals(ctx),
    workspaceMoneySettings(ctx),
    ctx.permissions.has("accounts:read") ? listAccounts(ctx) : Promise.resolve([]),
  ]);
  const today = todayIn(settings.timezone);
  const accs = accounts.filter((a) => !a.isLiability).map((a) => ({ id: a.id, name: a.name, currency: a.currency }));
  return (
    <div className="space-y-6" data-testid="goals-page">
      <PageHeader title={g.title} subtitle={g.subtitle} />
      {warnings.map((w) => (
        <p key={w.accountId} className="card border-warning p-3 text-sm" role="alert" data-testid="goal-warning">
          {g.overAllocated.replace("{account}", w.accountName).replace("{claimed}", w.claimed).replace("{balance}", w.balance).replace(/\{currency\}/g, w.currency)}
        </p>
      ))}
      {items.length === 0 ? <p className="card p-4 text-sm text-muted" data-testid="goals-empty">{g.empty}</p> : (
        <ul className="grid gap-3 lg:grid-cols-2" data-testid="goal-list">
          {items.map((x) => (
            <GoalCard key={x.id} t={t.p5} workspaceId={ctx.tenantId} goal={clientGoal(x)} accounts={accs} canManage={canManage} today={today} />
          ))}
        </ul>
      )}
      {canManage && items.some((x) => x.status === "active") && <FundingHelper t={t.p5} workspaceId={ctx.tenantId} currency={settings.base} today={today} />}
      {canManage && <GoalForm t={t.p5} workspaceId={ctx.tenantId} baseCurrency={settings.base} accounts={accs} canSuggest={ctx.permissions.has("reports:read")} />}
    </div>
  );
}
