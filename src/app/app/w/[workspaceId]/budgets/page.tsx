import Link from "next/link";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { BudgetCard, NewBudgetPanel, type BudgetCardData } from "@/components/budget/BudgetUI";
import { currentMonthIn } from "@/lib/budget/status";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { Money, isCurrencyCode } from "@/lib/money";
import { listBudgets } from "@/server/services/budgets";
import { getWorkspaceDetail, listCategories } from "@/server/services/workspaces";
import { monthSchema } from "@/server/validation/budget";
import { getPageWorkspace } from "../access";

export default async function BudgetsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ month?: string }>;
}) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  if (!ctx.permissions.has("budgets:read")) {
    const { t } = await getI18n();
    return (
      <div className="space-y-6">
        <PageHeader title={t.budgets.title} />
        <p className="card p-4 text-sm" data-testid="no-access">{t.ops.noAccess}</p>
      </div>
    );
  }
  const [{ locale, t }, ws, cats, sp] = await Promise.all([getI18n(), getWorkspaceDetail(ctx), listCategories(ctx), searchParams]);
  const month = monthSchema.safeParse(sp.month).success ? sp.month! : currentMonthIn(ws.timezone);
  const budgets = await listBudgets(ctx, month);
  const currency = isCurrencyCode(ws.baseCurrency) ? ws.baseCurrency : "AED";
  const money = (minor: bigint) => Money.ofMinor(minor, currency).format(locale);
  const name = (r: { nameAr: string; nameEn: string }) => (locale === "ar" ? r.nameAr : r.nameEn);
  const canEdit = ctx.permissions.has("budgets:write");

  const expenseCats = cats.filter((c) => c.kind === "expense" && !c.archived);
  const parents = expenseCats.filter((c) => !c.parentId);
  const categoryOptions = parents.flatMap((p) => [
    { value: p.id, label: name(p) },
    ...expenseCats.filter((c) => c.parentId === p.id).map((c) => ({ value: c.id, label: `— ${name(c)}` })),
  ]);

  const monthLabel = new Intl.DateTimeFormat(locale === "ar" ? "ar-AE" : "en-AE", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T00:00:00Z`),
  );

  const cards: BudgetCardData[] = budgets.map((b) => ({
    id: b.id,
    categoryId: b.categoryId,
    categoryName: locale === "ar" ? b.categoryNameAr : b.categoryNameEn,
    month: b.month,
    version: b.version,
    state: b.state,
    percentUsed: b.percentUsed,
    amountInput: Money.ofMinor(b.budgetMinor, currency).toDecimalString(),
    budget: money(b.budgetMinor),
    spent: money(b.spentMinor),
    remaining: money(b.remainingMinor),
    overBy: money(b.overByMinor),
  }));

  return (
    <div className="space-y-6" data-testid="budgets-page" data-month={month}>
      <PageHeader title={t.budgets.title} subtitle={`${ws.displayName} · ${t.budgets.subtitle}`} />
      <Link href={`/app/w/${ctx.tenantId}/budgets/plan?month=${month}`} className="btn-secondary inline-flex" data-testid="open-plan">{t.p5.plan.open}</Link>

      <form method="get" className="card flex flex-wrap items-end gap-3 p-4 sm:p-5" data-testid="budget-month-form">
        <div className="min-w-0 flex-1">
          <label htmlFor="month" className="field-label">{t.budgets.month}</label>
          <input id="month" name="month" type="month" defaultValue={month} required dir="ltr" className="field-input text-start" data-testid="budget-month" />
        </div>
        <button type="submit" className="btn-secondary">{t.budgets.show}</button>
      </form>

      <h2 className="text-lg font-semibold" data-testid="budget-month-label">{monthLabel}</h2>

      {cards.length === 0 ? (
        <p className="card p-5 text-sm text-muted" data-testid="budgets-empty">{t.budgets.empty}</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="budget-list">
          {cards.map((c) => (
            <li key={c.id}>
              <BudgetCard t={t.budgets} data={c} workspaceId={ctx.tenantId} categoryOptions={categoryOptions} canEdit={canEdit} />
            </li>
          ))}
        </ul>
      )}

      {canEdit ? (
        expenseCats.length > 0 ? (
          <NewBudgetPanel
            t={t.budgets}
            workspaceId={ctx.tenantId}
            month={month}
            categoryOptions={categoryOptions}
            amountHint={fmt(t.budgets.amountHint, { currency })}
          />
        ) : (
          <p className="text-sm text-muted">{t.budgets.noCategories}</p>
        )
      ) : (
        <p className="text-sm text-muted">{t.budgets.readOnly}</p>
      )}

      <p className="max-w-prose text-xs text-muted" data-testid="budget-rule">{t.budgets.rule}</p>
    </div>
  );
}
