import Link from "next/link";
import { JsonForm } from "@/components/capture/BizFinanceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { todayIn } from "@/lib/capture/parse";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { Money, isCurrencyCode } from "@/lib/money";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { searchTransactions } from "@/server/services/ledger-ops";
import { familySupport, giving, healthSnapshot, listReceivables, listRecipients, personalSummary } from "@/server/services/personal";
import { getPageWorkspace } from "../access";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
type SP = Record<string, string | undefined>;

function Tile({ label, value, id, sub }: { label: string; value: string; id: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-lg font-semibold"><span className="tabular" dir="ltr" data-testid={id}>{value}</span></div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
}

/** Personal finance (M02). Personal workspace only. */
export default async function PersonalPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<SP> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ t, locale }, sp] = await Promise.all([getI18n(), searchParams]);
  const P = t.p5.personal;
  if (ctx.kind !== "personal" || !ctx.permissions.has("reports:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={P.title} />
        <p className="card p-4 text-sm">{ctx.kind !== "personal" ? P.onlyPersonal : P.noPermission}</p>
      </div>
    );
  }
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const from = sp.from && DATE.test(sp.from) ? sp.from : `${today.slice(0, 4)}-01-01`;
  const to = sp.to && DATE.test(sp.to) && sp.to >= from ? sp.to : today;
  const rcp = sp.recipient ?? "";
  const ws = ctx.tenantId;
  const canPost = ctx.permissions.has("transactions:post");
  const canWrite = ctx.permissions.has("transactions:write");
  const [sum, health, give, people, fam, recv, accounts, recent] = await Promise.all([
    personalSummary(ctx, from, to),
    healthSnapshot(ctx),
    giving(ctx),
    listRecipients(ctx),
    familySupport(ctx, from, to, rcp ? [rcp] : []),
    listReceivables(ctx),
    listAccounts(ctx),
    searchTransactions(ctx, { pageSize: 50, kind: "expense" }),
  ]);
  const name = (x: { nameAr: string; nameEn: string }) => (locale === "ar" ? x.nameAr : x.nameEn);
  const pct = (v: string | null) => (v === null ? P.na : `${v}%`);
  const money = (minor: bigint) => (isCurrencyCode(base) ? Money.ofMinor(minor, base).toDecimalString() : minor.toString());
  const cash = accounts.filter((a) => !a.isLiability && a.currency === base).map((a) => ({ value: a.id, label: a.name }));
  const qs = (o: SP) => `?${new URLSearchParams(Object.entries({ from, to, recipient: rcp, ...o }).filter(([, v]) => v) as [string, string][]).toString()}`;
  const year = Number(today.slice(0, 4));
  return (
    <div className="space-y-6" data-testid="personal-page">
      <PageHeader title={P.title} subtitle={P.subtitle} />

      <form method="get" className="card flex flex-wrap items-end gap-3 p-4 text-sm">
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.from}</span><input name="from" type="date" dir="ltr" defaultValue={from} className="field-input" /></label>
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.to}</span><input name="to" type="date" dir="ltr" defaultValue={to} className="field-input" /></label>
        <button className="btn-secondary" type="submit">{P.show}</button>
      </form>

      <section className="card space-y-3 p-5" aria-labelledby="pf-health">
        <h2 id="pf-health" className="text-base font-semibold">{P.health}</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="pf-health">
          <Tile label={P.emergency} id="pf-emergency" value={health.emergencyMonths === null ? P.na : `${health.emergencyMonths} ${P.months}`} sub={`${P.cash}: ${health.cash} · ${P.baseline}: ${health.baselineMonthlyExpense ?? P.na}`} />
          <Tile label={P.debtBurden} id="pf-debt" value={pct(health.debtBurden)} sub={`${P.debtDue}: ${health.debtDue30}`} />
          <Tile label={P.trend} id="pf-trend" value={pct(health.spendingTrend)} sub={`${health.previousExpense} → ${health.recentExpense}`} />
        </div>
        <p className="text-xs text-muted">{fmt(P.healthNote, { from: health.window.from, to: health.window.to })}</p>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card space-y-3 p-5" aria-labelledby="pf-src">
          <h2 id="pf-src" className="text-base font-semibold">{P.sources} · {base}</h2>
          {sum.sources.length === 0 ? <p className="text-sm text-muted">{P.noIncome}</p> : (
            <table className="w-full text-sm" data-testid="pf-sources">
              <thead className="text-xs text-muted"><tr><th className="py-1 text-start font-medium">{P.source}</th><th className="text-end font-medium">{P.amount}</th><th className="text-end font-medium">{P.share}</th><th className="text-end font-medium">{P.count}</th></tr></thead>
              <tbody className="divide-y divide-border">
                {sum.sources.map((s) => (
                  <tr key={s.categoryId} data-testid="pf-source-row"><td className="py-1.5">{name(s)}</td><td className="text-end"><span className="tabular" dir="ltr">{s.total}</span></td><td className="text-end"><span className="tabular" dir="ltr">{pct(s.share)}</span></td><td className="text-end tabular">{s.count}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="card space-y-3 p-5" aria-labelledby="pf-sp">
          <h2 id="pf-sp" className="text-base font-semibold">{P.spending}</h2>
          <div className="grid grid-cols-3 gap-2" data-testid="pf-spending">
            <Tile label={P.essential} id="pf-essential" value={sum.spending.essential} sub={pct(sum.spending.essentialShare)} />
            <Tile label={P.discretionary} id="pf-discretionary" value={sum.spending.discretionary} sub={pct(sum.spending.discretionaryShare)} />
            <Tile label={P.unclassified} id="pf-unclassified" value={sum.spending.unclassified} sub={pct(sum.spending.unclassifiedShare)} />
          </div>
          <p className="text-sm">{P.expenseTotal}: <span className="tabular font-semibold" dir="ltr" data-testid="pf-expense">{sum.expense}</span></p>
          {sum.spending.sumsToTotal && <p className="text-xs text-success">✓ {P.sumsOk}</p>}
          <p className="text-xs text-muted"><Link className="underline" href={`/app/w/${ws}/categories`}>{P.classHint}</Link></p>
        </section>
      </div>

      <section className="card space-y-3 p-5" aria-labelledby="pf-give">
        <h2 id="pf-give" className="text-base font-semibold">{P.giving}</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="pf-giving">
          <Tile label={fmt(P.given, { year: String(give.year) })} id="pf-given" value={give.given} />
          <Tile label={P.target} id="pf-target" value={give.target ?? "—"} />
          <Tile label={P.progress} id="pf-progress" value={pct(give.progress)} />
          <Tile label={P.remaining} id="pf-remaining" value={give.remaining ?? "—"} />
        </div>
        {give.target === null && <p className="text-xs text-muted">{P.noTarget}</p>}
        {ctx.permissions.has("budgets:write") && (
          <JsonForm t={t.p5} path={`/workspaces/${ws}/personal/giving-target`} method="PUT" testId="pf-target-form" submit={P.setTarget} fixed={{ year }}
            fields={[{ name: "amount", label: `${P.target} (${year})`, type: "amount", required: true }]} />
        )}
      </section>

      <section className="card space-y-3 p-5" aria-labelledby="pf-fam">
        <h2 id="pf-fam" className="text-base font-semibold">{P.family}</h2>
        <p className="text-xs text-muted">{P.familyNote}</p>
        <div className="flex gap-2 overflow-x-auto pb-1">
          <Link href={qs({ recipient: "" })} className={`chip shrink-0 ${!rcp ? "bg-accent text-white" : "bg-surface-2"}`}>{P.all}</Link>
          {people.map((p) => <Link key={p.id} href={qs({ recipient: p.id })} className={`chip shrink-0 ${rcp === p.id ? "bg-accent text-white" : "bg-surface-2"}`} data-testid="pf-recipient-chip">{p.name}</Link>)}
        </div>
        <table className="w-full text-sm" data-testid="pf-family">
          <thead className="text-xs text-muted"><tr><th className="py-1 text-start font-medium">{P.recipient}</th><th className="text-end font-medium">{P.amount}</th><th className="text-end font-medium">{P.count}</th></tr></thead>
          <tbody className="divide-y divide-border">
            {fam.rows.map((r) => (
              <tr key={r.recipientId} data-testid="pf-family-row"><td className="py-1.5">{r.name}{r.relation && <span className="text-muted"> · {r.relation}</span>}</td><td className="text-end"><span className="tabular" dir="ltr">{r.total}</span></td><td className="text-end tabular">{r.count}</td></tr>
            ))}
            <tr className="font-semibold"><td className="py-1.5">{P.total}</td><td className="text-end"><span className="tabular" dir="ltr" data-testid="pf-family-total">{fam.total}</span></td><td /></tr>
          </tbody>
        </table>
        {canWrite && (
          <div className="space-y-3 border-t border-border pt-3">
            <JsonForm t={t.p5} path={`/workspaces/${ws}/personal/recipients`} testId="pf-recipient-form" submit={P.addRecipient}
              fields={[{ name: "name", label: P.name, required: true }, { name: "relation", label: P.relation }]} />
            {people.length > 0 && recent.items.length > 0 && (
              <JsonForm t={t.p5} path={`/workspaces/${ws}/personal/recipients/assign`} testId="pf-assign-form" submit={P.link}
                fields={[
                  { name: "transactionId", label: P.transaction, type: "select", options: recent.items.filter((x) => x.status !== "void").map((x) => ({ value: x.id, label: `${x.date} · ${money(x.amountMinor)} · ${x.description ?? ""}`.slice(0, 70) })) },
                  { name: "recipientId", label: P.recipient, type: "select", nullable: true, options: [...people.map((p) => ({ value: p.id, label: p.name })), { value: "", label: P.none }] },
                ]} />
            )}
          </div>
        )}
      </section>

      <section className="card space-y-3 p-5" aria-labelledby="pf-ob">
        <h2 id="pf-ob" className="text-base font-semibold">{P.onBehalf}</h2>
        <p className="text-xs text-muted">{P.onBehalfNote}</p>
        <p className="text-sm">{P.outstanding}: <span className="tabular font-semibold" dir="ltr" data-testid="pf-outstanding">{recv.outstanding}</span></p>
        {recv.items.length === 0 ? <p className="text-sm text-muted">{P.noOnBehalf}</p> : (
          <ul className="divide-y divide-border text-sm">
            {recv.items.map((r) => (
              <li key={r.id} className="space-y-2 py-2" data-testid="pf-receivable">
                <div className="flex flex-wrap justify-between gap-2">
                  <span>{r.person}{r.description && <span className="text-muted"> · {r.description}</span>} <span className="text-xs text-muted" dir="ltr">{r.incurredOn}</span></span>
                  <span className="text-xs"><span className="tabular" dir="ltr">{r.amount}</span> · {P.repaid} <span className="tabular" dir="ltr">{r.repaid}</span> · {r.open ? <>{P.outstanding} <span className="tabular font-semibold" dir="ltr" data-testid="pf-receivable-left">{r.outstanding}</span></> : <span className="text-success">{P.settled}</span>}</span>
                </div>
                {r.open && canPost && (
                  <JsonForm t={t.p5} path={`/workspaces/${ws}/personal/receivables/${r.id}`} testId="pf-repay-form" submit={P.repay}
                    fields={[{ name: "amount", label: P.amount, type: "amount", required: true }, { name: "accountId", label: P.account, type: "select", options: cash }, { name: "date", label: P.date, type: "date", required: true, initial: today }]} />
                )}
              </li>
            ))}
          </ul>
        )}
        {canPost && cash.length > 0 && (
          <div className="border-t border-border pt-3">
            <JsonForm t={t.p5} path={`/workspaces/${ws}/personal/receivables`} testId="pf-onbehalf-form" submit={P.record}
              fields={[
                { name: "person", label: P.person, required: true },
                { name: "amount", label: P.amount, type: "amount", required: true },
                { name: "accountId", label: P.account, type: "select", options: cash },
                { name: "date", label: P.date, type: "date", required: true, initial: today },
                { name: "description", label: P.description },
              ]} />
          </div>
        )}
      </section>

      <p className="text-xs text-muted">{P.household}</p>
    </div>
  );
}
