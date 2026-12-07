import { CategoryEditForm } from "@/components/capture/BizFinanceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { listCategories, listLedgerAccounts } from "@/server/services/workspaces";
import { getPageWorkspace } from "../access";

export default async function CategoriesPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ locale, t }, cats, ledger] = await Promise.all([getI18n(), listCategories(ctx), listLedgerAccounts(ctx)]);
  const name = (r: { nameAr: string; nameEn: string }) => (locale === "ar" ? r.nameAr : r.nameEn);
  const top = cats.filter((c) => !c.parentId);
  const children = (id: string) => cats.filter((c) => c.parentId === id);
  return (
    <div className="space-y-6">
      <PageHeader title={t.categories.title} subtitle={t.categories.subtitle} />
      {ctx.permissions.has("categories:write") && (
        <section className="card space-y-3 p-5" aria-labelledby="cat-edit">
          <h2 id="cat-edit" className="text-base font-semibold">{t.categories.edit}</h2>
          <CategoryEditForm
            t={t.p5}
            workspaceId={ctx.tenantId}
            categories={cats.filter((c) => !c.archived).map((c) => ({ id: c.id, label: `${c.kind === "income" ? t.categories.income : t.categories.expense} · ${name(c)}`, nameAr: c.nameAr, nameEn: c.nameEn, kind: c.kind, spendingClass: c.spendingClass ?? null }))}
            labels={{ category: t.categories.category, nameAr: t.categories.nameAr, nameEn: t.categories.nameEn, cls: t.categories.spendingClass, none: t.categories.unclassified, essential: t.categories.essential, discretionary: t.categories.discretionary, save: t.categories.save }}
          />
        </section>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        {(["income", "expense"] as const).map((kind) => (
          <section key={kind} className="card p-5 sm:p-6" aria-labelledby={`cat-${kind}`}>
            <h2 id={`cat-${kind}`} className="mb-3 text-base font-semibold">{t.categories[kind]}</h2>
            <ul className="divide-y divide-border text-sm" data-testid={`categories-${kind}`}>
              {top.filter((c) => c.kind === kind).map((c) => (
                <li key={c.id} className="py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium">{name(c)}</span>
                    {c.spendingClass && <span className="chip bg-surface-2 text-muted">{t.categories[c.spendingClass]}</span>}
                  </div>
                  {children(c.id).length > 0 && (
                    <ul className="mt-1.5 space-y-1 border-s-2 border-border ps-3 text-muted">
                      {children(c.id).map((s) => <li key={s.id}>{name(s)}</li>)}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <section className="card overflow-hidden" aria-labelledby="coa-h">
        <h2 id="coa-h" className="px-5 pb-3 pt-5 text-base font-semibold sm:px-6">{t.categories.chartOfAccounts}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-surface-2 text-xs text-muted">
              <tr>
                <th scope="col" className="px-5 py-2.5 text-start font-medium sm:px-6">{t.categories.code}</th>
                <th scope="col" className="px-3 py-2.5 text-start font-medium">{t.categories.name}</th>
                <th scope="col" className="px-5 py-2.5 text-start font-medium sm:px-6">{t.categories.class}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {ledger.map((a) => (
                <tr key={a.id}>
                  <td className="tabular px-5 py-2.5 sm:px-6" dir="ltr">{a.code}</td>
                  <td className={`px-3 py-2.5 ${a.parentId ? "ps-7" : "font-semibold"}`}>{name(a)}</td>
                  <td className="px-5 py-2.5 text-muted sm:px-6">{t.categories.classes[a.accountClass]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
