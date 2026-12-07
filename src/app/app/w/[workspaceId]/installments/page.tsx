import { PlanCard, PlanForm, type ClientPlan } from "@/components/capture/BnplUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { addDays, todayIn } from "@/lib/capture/parse";
import { getI18n } from "@/lib/i18n/server";
import { bnplDueBetween, bnplExposure, listPlans, type BnplPlanView } from "@/server/services/bnpl";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { listCategories } from "@/server/services/workspaces";
import { getPageWorkspace } from "../access";

/** Plain, serializable fields only (no bigint) for the client card. */
const clientPlan = (p: BnplPlanView): ClientPlan => ({
  id: p.id, provider: p.provider, merchant: p.merchant, purchaseDate: p.purchaseDate, currency: p.currency, price: p.price, downPayment: p.downPayment, financed: p.financed,
  fees: p.fees, outstanding: p.outstanding, lateFees: p.lateFees, state: p.state, categoryNameAr: p.categoryNameAr, cashAccountId: p.cashAccountId,
  installments: p.installments.map((i) => ({ no: i.no, dueDate: i.dueDate, amount: i.amount, fee: i.fee, state: i.state })),
  nextDue: p.nextDue && { no: p.nextDue.no, dueDate: p.nextDue.dueDate, total: p.nextDue.total },
});

export default async function InstallmentsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { t, locale } = await getI18n();
  const B = t.p5.bnpl;
  if (!ctx.permissions.has("reports:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={B.title} />
        <p className="card p-4 text-sm">{B.noPermission}</p>
      </div>
    );
  }
  const settings = await workspaceMoneySettings(ctx);
  const today = todayIn(settings.timezone);
  const canPost = ctx.permissions.has("transactions:post");
  const canCreate = canPost && ctx.permissions.has("accounts:write");
  const [plans, exposure, timeline, accounts, cats] = await Promise.all([
    listPlans(ctx),
    bnplExposure(ctx),
    bnplDueBetween(ctx, addDays(today, -365), addDays(today, 90)),
    ctx.permissions.has("accounts:read") ? listAccounts(ctx) : Promise.resolve([]),
    ctx.permissions.has("categories:read") ? listCategories(ctx) : Promise.resolve([]),
  ]);
  const accs = accounts.filter((a) => !a.isLiability && a.currency === settings.base).map((a) => ({ id: a.id, name: a.name }));
  const expenseCats = cats.filter((c) => c.kind === "expense" && !c.archived).map((c) => ({ id: c.id, name: locale === "en" ? c.nameEn : c.nameAr }));
  return (
    <div className="space-y-6" data-testid="bnpl-page">
      <PageHeader title={B.title} subtitle={B.subtitle} />
      <section className="card grid gap-2 p-4 text-sm sm:grid-cols-5" data-testid="bnpl-exposure">
        <h2 className="font-semibold sm:col-span-5">{B.exposureTitle}: <span data-testid="bnpl-total">{exposure.outstanding}</span> {exposure.currency}</h2>
        <p>{B.overdue}: {exposure.overdue}</p>
        <p>{B.due30}: <span data-testid="bnpl-due30">{exposure.due30}</span></p>
        <p>{B.due60}: {exposure.due60}</p>
        <p>{B.due90}: {exposure.due90}</p>
        <ul className="sm:col-span-5 text-xs text-muted">
          {exposure.byProvider.map((p) => <li key={p.provider}>{p.provider}: {p.outstanding} {exposure.currency}</li>)}
        </ul>
      </section>
      {timeline.length > 0 && (
        <section className="card p-4" data-testid="bnpl-timeline">
          <h2 className="mb-2 font-semibold">{B.timeline}</h2>
          <ul className="space-y-1 text-sm">
            {timeline.map((d) => (
              <li key={`${d.planId}-${d.no}`} className={d.state === "overdue" ? "text-danger" : ""} data-testid="bnpl-timeline-row">
                {d.dueDate} · {d.provider} · {d.merchant} · {B.installmentNo.replace("{no}", String(d.no))} · {d.total} {d.currency}
              </li>
            ))}
          </ul>
        </section>
      )}
      {plans.length === 0 ? <p className="card p-4 text-sm text-muted" data-testid="bnpl-empty">{B.empty}</p> : (
        <ul className="grid gap-3 lg:grid-cols-2" data-testid="bnpl-list">
          {plans.map((p) => <PlanCard key={p.id} t={t.p5} workspaceId={ctx.tenantId} plan={clientPlan(p)} accounts={accs} canPost={canPost} today={today} />)}
        </ul>
      )}
      {canCreate && expenseCats.length > 0 && <PlanForm t={t.p5} workspaceId={ctx.tenantId} baseCurrency={settings.base} accounts={accs} categories={expenseCats} today={today} />}
    </div>
  );
}
