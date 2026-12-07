import { ActionButton, JsonForm } from "@/components/capture/BizFinanceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { listAccounts } from "@/server/services/ledger";
import { listMerchants, listRules, merchantSuggestions } from "@/server/services/merchants";
import { listCategories } from "@/server/services/workspaces";
import { getPageWorkspace } from "../access";

/** Merchant directory (M06-F13) and automation rules (M10-F06). */
export default async function MerchantsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { t, locale } = await getI18n();
  const M = t.p5.merchants;
  const ws = ctx.tenantId;
  if (!ctx.permissions.has("transactions:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={M.title} />
        <p className="card p-4 text-sm">{t.ops.noAccess}</p>
      </div>
    );
  }
  const canWrite = ctx.permissions.has("categories:write");
  const [list, sugg, rules, cats, accounts] = await Promise.all([listMerchants(ctx), merchantSuggestions(ctx), listRules(ctx), listCategories(ctx), listAccounts(ctx)]);
  const name = (c: { nameAr: string; nameEn: string }) => (locale === "ar" ? c.nameAr : c.nameEn);
  const catOpts = [{ value: "", label: M.any }, ...cats.filter((c) => !c.archived).map((c) => ({ value: c.id, label: `${c.kind === "income" ? "＋ " : ""}${name(c)}` }))];
  const accOpts = [{ value: "", label: M.any }, ...accounts.map((a) => ({ value: a.id, label: a.name }))];
  const merchOpts = [{ value: "", label: M.any }, ...list.map((m) => ({ value: m.id, label: m.name }))];
  return (
    <div className="space-y-6" data-testid="merchants-page">
      <PageHeader title={M.title} subtitle={M.subtitle} />

      <section className="card space-y-3 p-4">
        <h2 className="font-semibold">{M.directory}</h2>
        {canWrite && (
          <JsonForm
            t={t.p5}
            path={`/workspaces/${ws}/merchants`}
            testId="merchant-form"
            submit={M.add}
            fields={[{ name: "name", label: M.name, required: true }, { name: "aliasesText", label: M.aliases }, { name: "phone", label: M.phone }, { name: "website", label: M.website }]}
          />
        )}
        {list.length === 0 ? (
          <p className="text-sm text-muted">{M.none}</p>
        ) : (
          <ul className="space-y-3" data-testid="merchant-list">
            {list.map((m) => (
              <li key={m.id} className="rounded-lg border border-border p-3 text-sm" data-testid="merchant-item">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium" data-testid="merchant-name">{m.name}</span>
                  <span className="text-xs text-muted">
                    {M.count}: <span className="tabular" data-testid="merchant-count">{m.count}</span>
                    {m.spent !== null && <> · {M.spent}: <span className="tabular" dir="ltr" data-testid="merchant-spent">{m.spent}</span></>}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-1 text-xs">
                  {m.aliases.map((a) => <span key={a.id} className="chip bg-surface-2">{a.alias}</span>)}
                </div>
                {m.rawSpellings.length > 0 && <p className="mt-1 text-xs text-muted" dir="auto">{M.spellings}: {m.rawSpellings.join(" · ")}</p>}
                {(m.phone || m.website) && <p className="mt-1 text-xs" dir="ltr">{[m.phone, m.website].filter(Boolean).join(" · ")}</p>}
                {canWrite && (
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <JsonForm t={t.p5} path={`/workspaces/${ws}/merchants/${m.id}`} method="PATCH" testId="alias-form" submit={M.save} fields={[{ name: "alias", label: M.addAlias, required: true }]} />
                    <ActionButton t={t.p5} path={`/workspaces/${ws}/merchants/${m.id}`} method="DELETE" label={M.remove} testId="merchant-delete" />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {canWrite && sugg.length > 0 && (
          <div className="space-y-1" data-testid="merchant-suggestions">
            <h3 className="text-sm font-medium">{M.suggestions}</h3>
            {sugg.map((s) => (
              <div key={s.name} className="flex flex-wrap items-center gap-2 text-xs">
                <span dir="auto">{s.samples.join(" · ")}</span> <span className="text-muted">({s.count})</span>
                <ActionButton t={t.p5} path={`/workspaces/${ws}/merchants`} body={{ name: s.samples[0].slice(0, 80), aliases: s.samples.map((x) => x.slice(0, 80)) }} label={M.addAsMerchant} testId="suggestion-add" />
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card space-y-3 p-4">
        <h2 className="font-semibold">{M.rules}</h2>
        {canWrite && (
          <JsonForm
            t={t.p5}
            path={`/workspaces/${ws}/rules`}
            testId="rule-form"
            submit={M.newRule}
            fields={[
              { name: "merchantId", label: M.merchant, type: "select", options: merchOpts, nullable: true },
              { name: "phrase", label: M.phrase, nullable: true },
              { name: "categoryId", label: M.category, type: "select", options: catOpts, nullable: true },
              { name: "financialAccountId", label: M.account, type: "select", options: accOpts, nullable: true },
              { name: "priority", label: M.priority, type: "int", initial: "100" },
            ]}
          />
        )}
        {rules.length === 0 ? (
          <p className="text-sm text-muted">{M.noRules}</p>
        ) : (
          <ul className="divide-y divide-border text-sm" data-testid="rule-list">
            {rules.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="rule-item" data-active={r.active}>
                <span>
                  <span className="tabular text-xs text-muted">#{r.priority}</span> «{r.target}» → {[locale === "ar" ? r.categoryNameAr : r.categoryNameEn, r.accountName].filter(Boolean).join(" · ")}
                </span>
                {canWrite && (
                  <span className="flex gap-2">
                    <ActionButton t={t.p5} path={`/workspaces/${ws}/rules/${r.id}`} method="PATCH" body={{ active: !r.active }} label={r.active ? M.disable : M.enable} testId="rule-toggle" />
                    <ActionButton t={t.p5} path={`/workspaces/${ws}/rules/${r.id}`} method="DELETE" label={M.remove} testId="rule-delete" />
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
