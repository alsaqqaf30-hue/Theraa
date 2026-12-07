import { CostClassSelect, JsonForm } from "@/components/capture/BizFinanceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { todayIn } from "@/lib/capture/parse";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { Money, isCurrencyCode } from "@/lib/money";
import { balanceSheet, costClasses, getFinanceSettings, listDimensions, listFixedAssets, listReimbursements, profitAndLoss, vatSummary } from "@/server/services/bizfinance";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { searchTransactions } from "@/server/services/ledger-ops";
import { listCategories } from "@/server/services/workspaces";
import { getPageWorkspace } from "../access";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
type SP = Record<string, string | undefined>;

function Row({ k, v, strong, id }: { k: string; v: string; strong?: boolean; id?: string }) {
  return (
    <div className={`flex justify-between gap-3 py-1 ${strong ? "border-t border-border font-semibold" : ""}`}><span>{k}</span><span className="tabular" dir="ltr" data-testid={id}>{v}</span></div>
  );
}

/** Business finance (M03): statements, owner money, reimbursements, fixed assets, projects, cost classes, period lock. */
export default async function FinancePage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<SP> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ t, locale }, sp] = await Promise.all([getI18n(), searchParams]);
  const B = t.p5.bizfin;
  if (ctx.kind !== "business" || !ctx.permissions.has("reports:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={B.title} />
        <p className="card p-4 text-sm">{ctx.kind !== "business" ? B.onlyBusiness : B.noPermission}</p>
      </div>
    );
  }
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const from = sp.from && DATE.test(sp.from) ? sp.from : `${today.slice(0, 4)}-01-01`;
  const to = sp.to && DATE.test(sp.to) && sp.to >= from ? sp.to : today;
  const asOf = sp.asOf && DATE.test(sp.asOf) ? sp.asOf : today;
  const basis = sp.basis === "cash" ? "cash" : "accrual";
  const by = sp.by === "project" || sp.by === "cost_center" ? sp.by : null;
  const ws = ctx.tenantId;
  const canPost = ctx.permissions.has("transactions:post");
  const canCats = ctx.permissions.has("categories:write");
  const [pl, bs, vat, reimb, fixed, dims, classes, settings, accounts, cats, recent] = await Promise.all([
    profitAndLoss(ctx, { from, to, basis, by }),
    balanceSheet(ctx, asOf),
    vatSummary(ctx, from, to),
    listReimbursements(ctx),
    listFixedAssets(ctx),
    listDimensions(ctx),
    costClasses(ctx),
    getFinanceSettings(ctx),
    listAccounts(ctx),
    listCategories(ctx),
    searchTransactions(ctx, { pageSize: 50 }),
  ]);
  const name = (x: { nameAr: string; nameEn: string }) => (locale === "ar" ? x.nameAr : x.nameEn);
  const cash = accounts.filter((a) => !a.isLiability && a.currency === base).map((a) => ({ value: a.id, label: a.name }));
  const expCats = cats.filter((c) => c.kind === "expense" && !c.archived).map((c) => ({ value: c.id, label: name(c) }));
  const money = (minor: bigint) => (isCurrencyCode(base) ? Money.ofMinor(minor, base).toDecimalString() : minor.toString());
  const projects = dims.filter((d) => d.kind === "project");
  const centres = dims.filter((d) => d.kind === "cost_center");
  return (
    <div className="space-y-6" data-testid="bizfin-page">
      <PageHeader title={B.title} subtitle={B.subtitle} />

      <form method="get" className="card flex flex-wrap items-end gap-3 p-4 text-sm">
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{B.from}</span><input name="from" type="date" dir="ltr" defaultValue={from} className="field-input" /></label>
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{B.to}</span><input name="to" type="date" dir="ltr" defaultValue={to} className="field-input" /></label>
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{B.basis}</span>
          <select name="basis" defaultValue={basis} className="field-input appearance-auto" data-testid="bf-basis"><option value="accrual">{B.accrual}</option><option value="cash">{B.cash}</option></select>
        </label>
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{B.by}</span>
          <select name="by" defaultValue={by ?? ""} className="field-input appearance-auto" data-testid="bf-by"><option value="">{B.none}</option><option value="project">{B.project}</option><option value="cost_center">{B.costCenter}</option></select>
        </label>
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{B.asOf}</span><input name="asOf" type="date" dir="ltr" defaultValue={asOf} className="field-input" /></label>
        <button className="btn-secondary" type="submit" data-testid="bf-show">{B.show}</button>
      </form>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card p-5 text-sm" data-testid="bf-pnl">
          <h2 className="mb-1 font-semibold">{B.pnl}</h2>
          <p className="mb-3 text-xs text-muted">{pl.label} · {from} ← {to} · {base}</p>
          {pl.revenue.rows.map((r) => <Row key={`r${r.categoryId ?? r.nameEn}`} k={name(r)} v={r.total} />)}
          <Row k={B.revenue} v={pl.revenue.total} strong id="bf-revenue" />
          {pl.costOfSales.rows.map((r) => <Row key={`c${r.categoryId ?? r.nameEn}`} k={name(r)} v={r.total} />)}
          <Row k={B.costOfSales} v={pl.costOfSales.total} strong id="bf-cos" />
          <Row k={B.grossProfit} v={pl.grossProfit} strong id="bf-gross" />
          {pl.overhead.rows.map((r) => <Row key={`o${r.categoryId ?? r.nameEn}`} k={name(r)} v={r.total} />)}
          <Row k={B.overhead} v={pl.overhead.total} strong id="bf-overhead" />
          <Row k={B.netProfit} v={pl.netProfit} strong id="bf-net" />
          {pl.reconciles !== null && <p className={`mt-2 text-xs ${pl.reconciles ? "text-success" : "text-danger"}`} data-testid="bf-reconciles">{pl.reconciles ? B.reconciles : B.notReconciled}</p>}
          {pl.byDimension && (
            <table className="mt-4 w-full text-xs" data-testid="bf-by-table">
              <thead><tr className="text-muted"><th className="text-start">{by === "project" ? B.project : B.costCenter}</th><th className="text-end">{B.revenue}</th><th className="text-end">{B.costOfSales}</th><th className="text-end">{B.grossProfit}</th><th className="text-end">{B.operatingProfit}</th></tr></thead>
              <tbody>
                {pl.byDimension.map((d) => (
                  <tr key={d.id ?? "none"} data-testid="bf-by-row"><td>{d.name ?? B.unassigned}</td><td className="text-end"><span dir="ltr">{d.revenue}</span></td><td className="text-end"><span dir="ltr">{d.costOfSales}</span></td><td className="text-end"><span dir="ltr">{d.grossProfit}</span></td><td className="text-end"><span dir="ltr">{d.operatingProfit}</span></td></tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="card p-5 text-sm" data-testid="bf-bs">
          <h2 className="mb-1 font-semibold">{B.balanceSheet}</h2>
          <p className="mb-3 text-xs text-muted">{B.asOf} {asOf}</p>
          {bs.assets.rows.map((r) => <Row key={r.code} k={`${r.code} ${name(r)}`} v={r.amount} />)}
          <Row k={B.assets} v={bs.assets.total} strong id="bf-assets" />
          {bs.liabilities.rows.map((r) => <Row key={r.code} k={`${r.code} ${name(r)}`} v={r.amount} />)}
          <Row k={B.liabilities} v={bs.liabilities.total} strong />
          {bs.equity.rows.map((r) => <Row key={r.code} k={`${r.code} ${name(r)}`} v={r.amount} />)}
          <Row k={B.currentEarnings} v={bs.equity.currentEarnings} />
          <Row k={B.equity} v={bs.equity.total} strong />
          <p className={`mt-2 text-xs ${bs.balanced ? "text-success" : "text-danger"}`} data-testid="bf-balanced">{bs.balanced ? B.balanced : B.unbalanced}</p>
          <h3 className="mt-5 mb-1 font-semibold">{B.vat}</h3>
          <Row k={B.outputVat} v={vat.outputVat} />
          <Row k={B.inputVat} v={vat.inputVat} />
          <Row k={B.netVat} v={vat.netPayable} strong />
          <p className="mt-1 text-xs text-muted">{vat.note}</p>
        </section>
      </div>

      {canPost && (
        <section className="card space-y-3 p-5" data-testid="bf-owner">
          <h2 className="font-semibold">{B.owner}</h2>
          <p className="text-xs text-muted">{B.ownerHint}</p>
          <JsonForm t={t.p5} path={`/workspaces/${ws}/business/owner`} fixed={{ action: "contribution" }} submit={B.contribution} testId="bf-contrib"
            fields={[{ name: "accountId", label: B.account, type: "select", options: cash }, { name: "amount", label: B.amount, type: "amount", required: true }, { name: "date", label: B.date, type: "date", required: true, initial: today }, { name: "as", label: B.as, type: "select", options: [{ value: "equity", label: B.asEquity }, { value: "loan", label: B.asLoan }] }]} />
          <JsonForm t={t.p5} path={`/workspaces/${ws}/business/owner`} fixed={{ action: "withdrawal" }} submit={B.withdrawal} testId="bf-draw"
            fields={[{ name: "accountId", label: B.account, type: "select", options: cash }, { name: "amount", label: B.amount, type: "amount", required: true }, { name: "date", label: B.date, type: "date", required: true, initial: today }]} />
        </section>
      )}

      <section className="card space-y-3 p-5 text-sm" data-testid="bf-reimb">
        <h2 className="font-semibold">{B.reimb}</h2>
        <p className="text-xs text-muted">{B.reimbHint}</p>
        {canPost && (
          <JsonForm t={t.p5} path={`/workspaces/${ws}/business/reimbursements`} submit={B.record} testId="bf-reimb-form"
            fields={[{ name: "payee", label: B.payee, required: true }, { name: "categoryId", label: B.category, type: "select", options: expCats }, { name: "amount", label: B.amount, type: "amount", required: true }, { name: "date", label: B.date, type: "date", required: true, initial: today }]} />
        )}
        {reimb.length === 0 ? <p className="text-muted">{B.noReimb}</p> : (
          <ul className="divide-y divide-border">
            {reimb.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="bf-reimb-row">
                <span>{r.payee} · {locale === "ar" ? r.categoryNameAr : r.categoryNameEn} · <span dir="ltr">{r.amount}</span> · {r.incurredOn}</span>
                {r.open ? (
                  canPost ? <JsonForm t={t.p5} path={`/workspaces/${ws}/business/reimbursements/${r.id}`} submit={B.settle} testId="bf-settle" fields={[{ name: "accountId", label: B.account, type: "select", options: cash }, { name: "date", label: B.date, type: "date", required: true, initial: today }]} /> : <span className="chip bg-accent-soft text-accent-ink">{B.open}</span>
                ) : <span className="chip bg-surface-2 text-muted" data-testid="bf-reimb-settled">{fmt(B.settled, { date: r.settledOn! })}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card space-y-3 p-5 text-sm" data-testid="bf-fixed">
        <h2 className="font-semibold">{B.assetsFixed}</h2>
        <p className="text-xs text-muted">{B.assetsHint}</p>
        {canPost && (
          <>
            <JsonForm t={t.p5} path={`/workspaces/${ws}/business/fixed-assets`} submit={B.register} testId="bf-asset-form"
              fields={[{ name: "name", label: B.name, required: true }, { name: "cost", label: B.cost, type: "amount", required: true }, { name: "salvage", label: B.salvage, type: "amount" }, { name: "lifeMonths", label: B.life, type: "int", required: true }, { name: "acquiredOn", label: B.acquired, type: "date", required: true, initial: today }, { name: "paidFromAccountId", label: B.paidFrom, type: "select", options: cash }]} />
            <JsonForm t={t.p5} path={`/workspaces/${ws}/business/fixed-assets/depreciation`} submit={B.run} testId="bf-dep" fields={[{ name: "month", label: B.runThrough, type: "month", required: true, initial: today.slice(0, 7) }]} />
          </>
        )}
        {fixed.length === 0 ? <p className="text-muted">{B.noAssets}</p> : (
          <table className="w-full text-xs">
            <thead><tr className="text-muted"><th className="text-start">{B.name}</th><th className="text-end">{B.cost}</th><th className="text-end">{B.monthly}</th><th className="text-end">{B.accumulated}</th><th className="text-end">{B.nbv}</th></tr></thead>
            <tbody>{fixed.map((a) => <tr key={a.id} data-testid="bf-asset-row"><td>{a.name} <span className="text-muted">({a.acquiredOn}, {a.lifeMonths})</span></td><td className="text-end"><span dir="ltr">{a.cost}</span></td><td className="text-end"><span dir="ltr">{a.monthly}</span></td><td className="text-end"><span dir="ltr" data-testid="bf-asset-acc">{a.accumulated}</span></td><td className="text-end"><span dir="ltr">{a.netBookValue}</span></td></tr>)}</tbody>
          </table>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card space-y-3 p-5 text-sm" data-testid="bf-dims">
          <h2 className="font-semibold">{B.dims}</h2>
          {canCats && <JsonForm t={t.p5} path={`/workspaces/${ws}/business/dimensions`} submit={B.add} testId="bf-dim-form" fields={[{ name: "kind", label: B.kind, type: "select", options: [{ value: "project", label: B.project }, { value: "cost_center", label: B.costCenter }] }, { name: "name", label: B.name, required: true }]} />}
          <p className="text-xs" data-testid="bf-dim-list">{B.project}: {projects.map((d) => d.name).join("، ") || "—"} · {B.costCenter}: {centres.map((d) => d.name).join("، ") || "—"}</p>
          {canPost && dims.length > 0 && (
            <JsonForm t={t.p5} path={`/workspaces/${ws}/business/dimensions/assign`} method="PUT" submit={B.assign} testId="bf-assign"
              fields={[
                { name: "transactionId", label: B.transaction, type: "select", options: recent.items.filter((x) => x.status !== "void").map((x) => ({ value: x.id, label: `${x.date} · ${money(x.amountMinor)} · ${x.description ?? ""}`.slice(0, 70) })) },
                ...(projects.length ? [{ name: "projectId", label: B.project, type: "select" as const, options: projects.map((d) => ({ value: d.id, label: d.name })) }] : []),
                ...(centres.length ? [{ name: "costCenterId", label: B.costCenter, type: "select" as const, options: centres.map((d) => ({ value: d.id, label: d.name })) }] : []),
              ]} />
          )}
        </section>
        <section className="card space-y-3 p-5 text-sm" data-testid="bf-classes">
          <h2 className="font-semibold">{B.costClasses}</h2>
          <ul className="divide-y divide-border">
            {classes.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 py-1.5" data-testid="bf-class-row">
                <span>{name(c)}</span>
                {canCats ? <CostClassSelect t={t.p5} workspaceId={ws} categoryId={c.id} value={c.costClass} /> : <span className="text-muted">{c.costClass === "direct" ? B.directCost : B.overheadCost}</span>}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="card space-y-3 p-5 text-sm" data-testid="bf-settings">
        <h2 className="font-semibold">{B.settings}</h2>
        <p className="text-xs text-muted">{B.lockHint}</p>
        <p data-testid="bf-lock-state">{settings.lockedThrough ? `${B.lockedThrough}: ${settings.lockedThrough}` : B.noLock}</p>
        {ctx.permissions.has("periods:manage") && (
          <JsonForm t={t.p5} path={`/workspaces/${ws}/business/finance-settings`} method="PUT" submit={B.save} testId="bf-lock"
            fields={[{ name: "lockedThrough", label: B.lockedThrough, type: "date", nullable: true, initial: settings.lockedThrough ?? "" }]} />
        )}
        {ctx.permissions.has("workspace:update") && (
          <JsonForm t={t.p5} path={`/workspaces/${ws}/business/finance-settings`} method="PUT" submit={B.save} testId="bf-drawas"
            fields={[{ name: "ownerDrawAs", label: B.drawAs, type: "select", initial: settings.ownerDrawAs, options: [{ value: "drawings", label: B.drawings }, { value: "dividends", label: B.dividends }] }]} />
        )}
      </section>
    </div>
  );
}
