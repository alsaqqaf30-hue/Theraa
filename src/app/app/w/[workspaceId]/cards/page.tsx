import { CardForm, CardPanel, type ClientCard } from "@/components/capture/CardsUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { todayIn } from "@/lib/capture/parse";
import { getI18n } from "@/lib/i18n/server";
import { cardsSummary, type CardView } from "@/server/services/cards";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { listCategories } from "@/server/services/workspaces";
import { getPageWorkspace } from "../access";

/** Plain, serializable fields only (no bigint) for the client panel. */
const clientCard = (c: CardView): ClientCard => ({
  id: c.id, name: c.name, currency: c.currency, issuer: c.issuer, masked: c.masked, limit: c.limit, outstanding: c.outstanding, available: c.available,
  utilization: c.utilization, currentSpending: c.currentSpending, points: c.points, cashback: c.cashback,
  statement: c.statement && {
    closeDate: c.statement.closeDate, dueDate: c.statement.dueDate, statementBalance: c.statement.statementBalance, minimumDue: c.statement.minimumDue, paid: c.statement.paid,
    minimumRemaining: c.statement.minimumRemaining, fullRemaining: c.statement.fullRemaining, status: c.statement.status,
  },
});

export default async function CardsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { t, locale } = await getI18n();
  const C = t.p5.cards;
  if (!ctx.permissions.has("reports:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={C.title} />
        <p className="card p-4 text-sm">{C.noPermission}</p>
      </div>
    );
  }
  const settings = await workspaceMoneySettings(ctx);
  const today = todayIn(settings.timezone);
  const canPost = ctx.permissions.has("transactions:post");
  const canManage = ctx.permissions.has("accounts:write");
  const [summary, accounts, cats] = await Promise.all([
    cardsSummary(ctx),
    ctx.permissions.has("accounts:read") ? listAccounts(ctx) : Promise.resolve([]),
    ctx.permissions.has("categories:read") ? listCategories(ctx) : Promise.resolve([]),
  ]);
  const payFrom = accounts.filter((a) => !a.isLiability).map((a) => ({ id: a.id, name: a.name }));
  const expenseCats = cats.filter((c) => c.kind === "expense" && !c.archived).map((c) => ({ id: c.id, name: locale === "en" ? c.nameEn : c.nameAr }));
  const o = summary.overall;
  return (
    <div className="space-y-6" data-testid="cards-page">
      <PageHeader title={C.title} subtitle={C.subtitle} />
      {summary.cards.length > 0 && (
        <section className="card p-4 text-sm" data-testid="cards-overall">
          <p>
            {C.overall}: <strong data-testid="cards-overall-util">{o.utilization === null ? C.na : `${o.utilization}%`}</strong>
            {o.limit && <span> ({o.used} / {o.limit} {summary.currency})</span>}
          </p>
          <p className="text-xs text-muted">{o.formula}</p>
          {o.excluded.length > 0 && <p className="text-xs text-muted">{C.excluded.replace("{names}", o.excluded.join("، "))}</p>}
        </section>
      )}
      {summary.cards.length === 0 ? <p className="card p-4 text-sm text-muted" data-testid="cards-empty">{C.empty}</p> : (
        <ul className="grid gap-3 lg:grid-cols-2" data-testid="card-list">
          {summary.cards.map((c) => <CardPanel key={c.id} t={t.p5} workspaceId={ctx.tenantId} card={clientCard(c)} accounts={payFrom} categories={expenseCats} canPost={canPost} canManage={canManage} today={today} />)}
        </ul>
      )}
      {canManage && <CardForm t={t.p5} workspaceId={ctx.tenantId} baseCurrency={settings.base} />}
    </div>
  );
}
