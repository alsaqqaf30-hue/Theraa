import { Briefcase, Info, User } from "lucide-react";
import Link from "next/link";
import { JsonForm } from "@/components/capture/BizFinanceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { CURRENCIES } from "@/lib/money";
import { requirePageSession } from "@/server/auth/session";
import { consolidate, getGroupSettings, linkCandidates, listLinks, stakeAssets } from "@/server/services/group";
import { todayIn } from "@/lib/capture/parse";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Combined / all-business management view (M04). */
export default async function CombinedPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requirePageSession();
  const sp = await searchParams;
  const scope = sp.scope === "businesses" ? "businesses" : "all";
  const today = todayIn("Asia/Dubai");
  const from = sp.from && DATE.test(sp.from) ? sp.from : `${today.slice(0, 7)}-01`;
  const to = sp.to && DATE.test(sp.to) && sp.to >= from ? sp.to : today;
  const asOf = sp.asOf && DATE.test(sp.asOf) ? sp.asOf : to;
  const view = sp.view === "ownership" ? "ownership" : "full";
  const uid = session.user.id;
  const [{ t }, r, settings, candidates, links, stakes] = await Promise.all([getI18n(), consolidate(uid, { scope, from, to, asOf, view }), getGroupSettings(uid), linkCandidates(uid), listLinks(uid), stakeAssets(uid)]);
  const G = t.p5.group;
  const qs = (extra: Record<string, string>) => `/app/combined?${new URLSearchParams({ scope, from, to, asOf, view, ...extra })}`;
  const curOpts = Object.keys(CURRENCIES).map((c) => ({ value: c, label: c }));
  const businesses = r.entities.filter((e) => e.kind === "business");
  const cand = candidates.map((c) => ({ value: c.id, label: `${c.workspace} · ${c.date} · ${c.amount} ${c.currency} · ${c.description ?? ""}`.slice(0, 90) }));
  const num = "text-end tabular";
  return (
    <div className="space-y-6" data-testid="combined-view" data-scope={scope}>
      <PageHeader
        title={scope === "businesses" ? t.combined.titleBusinesses : t.combined.title}
        subtitle={t.combined.subtitle}
        actions={
          <div className="flex rounded-xl border border-border bg-surface-2 p-1 text-sm">
            {(["all", "businesses"] as const).map((s) => (
              <Link key={s} href={`/app/combined?scope=${s}`} aria-current={scope === s ? "page" : undefined} className={`rounded-lg px-3 py-1.5 ${scope === s ? "bg-surface font-semibold shadow-card" : "text-muted"}`}>
                {s === "all" ? t.combined.scopeAll : t.combined.scopeBusinesses}
              </Link>
            ))}
          </div>
        }
      />

      <form method="get" className="card flex flex-wrap items-end gap-3 p-4 text-sm">
        <input type="hidden" name="scope" value={scope} />
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{G.from}</span><input name="from" type="date" dir="ltr" defaultValue={from} className="field-input" /></label>
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{G.to}</span><input name="to" type="date" dir="ltr" defaultValue={to} className="field-input" /></label>
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{G.asOf}</span><input name="asOf" type="date" dir="ltr" defaultValue={asOf} className="field-input" /></label>
        <div className="flex gap-2">
          {(["full", "ownership"] as const).map((v) => <Link key={v} href={qs({ view: v })} className={`chip ${view === v ? "bg-accent text-white" : "bg-surface-2"}`} data-testid={`grp-view-${v}`}>{G[v]}</Link>)}
        </div>
        <button className="btn-secondary" type="submit">{G.show}</button>
      </form>

      <section className="card p-5 sm:p-6" aria-labelledby="figures-h" data-testid="combined-figures">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="figures-h" className="text-base font-semibold">{t.combined.figuresTitle} · {r.currency}</h2>
          <span className="chip bg-accent-soft text-accent-ink">{r.label}</span>
        </div>
        <div className="grid grid-cols-2 gap-3 text-sm lg:grid-cols-6">
          {([[G.income, r.combined.income, "grp-income"], [G.expense, r.combined.expense, "grp-expense"], [G.net, r.combined.net, "grp-net"], [G.cashIn, r.combined.externalCashIn, "grp-cash-in"], [G.cashOut, r.combined.externalCashOut, "grp-cash-out"], [G.netWorth, r.combined.netWorth, "grp-net-worth"]] as const).map(([k, v, id]) => (
            <div key={id} className="rounded-xl border border-border p-3"><p className="text-xs text-muted">{k}</p><p className="mt-1 font-bold tabular" dir="ltr" data-testid={id}>{v}</p></div>
          ))}
        </div>
        {!r.complete && <p className="mt-3 text-sm text-danger" role="alert" data-testid="grp-missing">{fmt(G.missingRates, { list: r.missingRates.map((m) => `${m.workspace} (${m.currency}, ${m.date})`).join("، ") })}</p>}
        <p className="mt-3 text-xs text-muted">{fmt(G.ownerFlows, { c: r.ownerFlows.contributions, d: r.ownerFlows.distributions, t: r.ownerFlows.transfers, i: r.ownerFlows.intercompany })}</p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-xs" data-testid="grp-recon">
            <thead><tr className="text-muted"><th className="text-start">{G.entity}</th><th className="text-end">{G.income}</th><th className="text-end">{G.expense}</th><th className="text-end">{G.cashIn}</th><th className="text-end">{G.cashOut}</th><th className="text-end">{G.netWorth}</th></tr></thead>
            <tbody>
              {r.entities.map((e) => (
                <tr key={e.id} data-testid="grp-entity">
                  <td>{e.name} <span className="text-muted">({e.baseCurrency}{e.ownershipPct && view === "ownership" ? ` · ${e.ownershipPct}%` : ""})</span>{e.excludedStake !== "0.00" && <span className="block text-muted">{fmt(G.excludedStake, { amount: e.excludedStake })}</span>}</td>
                  <td className={num}><span dir="ltr">{e.income}</span></td><td className={num}><span dir="ltr">{e.expense}</span></td><td className={num}><span dir="ltr">{e.cashIn}</span></td><td className={num}><span dir="ltr">{e.cashOut}</span></td><td className={num}><span dir="ltr">{e.netWorth ?? "—"}</span></td>
                </tr>
              ))}
              <tr className="text-danger"><td>{G.eliminations}</td><td className={num}><span dir="ltr">{neg(r.eliminations.income)}</span></td><td className={num}><span dir="ltr">{neg(r.eliminations.expense)}</span></td><td className={num}><span dir="ltr">{neg(r.eliminations.cashIn)}</span></td><td className={num}><span dir="ltr">{neg(r.eliminations.cashOut)}</span></td><td /></tr>
              <tr className="border-t border-border font-semibold"><td>{G.combinedRow}</td><td className={num}><span dir="ltr">{r.combined.income}</span></td><td className={num}><span dir="ltr">{r.combined.expense}</span></td><td className={num}><span dir="ltr">{r.combined.externalCashIn}</span></td><td className={num}><span dir="ltr">{r.combined.externalCashOut}</span></td><td className={num}><span dir="ltr">{r.combined.netWorth}</span></td></tr>
            </tbody>
          </table>
          <p className={`mt-2 text-xs ${r.reconciles ? "text-success" : "text-danger"}`}>{G.reconciles}</p>
        </div>
        <p className="mt-3 flex items-center gap-2 text-xs text-muted"><Info className="size-3.5" aria-hidden />{t.combined.disclaimer}</p>
      </section>

      <section className="card space-y-3 p-5 text-sm" data-testid="grp-links">
        <h2 className="font-semibold">{G.links}</h2>
        <p className="text-xs text-muted">{G.linksHint}</p>
        {cand.length > 1 && (
          <JsonForm t={t.p5} path="/combined/links" submit={G.link} testId="grp-link-form"
            fields={[{ name: "kind", label: G.kind, type: "select", options: (Object.keys(G.kinds) as (keyof typeof G.kinds)[]).map((k) => ({ value: k, label: G.kinds[k] })) }, { name: "aTransactionId", label: G.side, type: "select", options: cand }, { name: "bTransactionId", label: G.other, type: "select", options: cand, initial: cand[1]?.value }]} />
        )}
        {r.eliminations.rows.length === 0 && links.length === 0 ? <p className="text-muted">{G.noLinks}</p> : (
          <ul className="divide-y divide-border">
            {r.eliminations.rows.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="grp-link-row">
                <span><span className="chip me-2 bg-surface-2">{G.kinds[l.kind]}</span>{l.sides.map((s) => `${s.workspace} (${s.date})`).join(" ↔ ")} · <span dir="ltr">{l.amount}</span></span>
                <JsonForm t={t.p5} path={`/combined/links/${l.id}`} method="DELETE" submit={G.unlink} testId="grp-unlink" fields={[]} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card space-y-4 p-5 text-sm" data-testid="grp-settings">
        <h2 className="font-semibold">{G.settings}</h2>
        <JsonForm t={t.p5} path="/combined/settings" method="PUT" submit={G.save} testId="grp-currency" fields={[{ name: "reportingCurrency", label: G.currency, type: "select", options: curOpts, initial: settings.reportingCurrency }]} />
        <JsonForm t={t.p5} path="/combined/rates" submit={G.addRate} testId="grp-rate"
          fields={[{ name: "from", label: G.rateFrom, type: "select", options: curOpts, initial: "USD" }, { name: "to", label: G.rateTo, type: "select", options: curOpts, initial: settings.reportingCurrency }, { name: "rate", label: G.rate, required: true }, { name: "asOf", label: G.rateDate, type: "date", required: true, initial: today }, { name: "source", label: G.source }]} />
        {settings.rates.length === 0 ? <p className="text-xs text-muted">{G.noRates}</p> : (
          <ul className="text-xs" data-testid="grp-rates">{settings.rates.map((x) => <li key={x.id} dir="ltr">1 {x.from} = {x.rate} {x.to} · {x.asOf}{x.source ? ` · ${x.source}` : ""}</li>)}</ul>
        )}
        {businesses.length > 0 && (
          <JsonForm t={t.p5} path="/combined/ownership" method="PUT" submit={G.setOwnership} testId="grp-own"
            fields={[{ name: "workspaceId", label: G.business, type: "select", options: businesses.map((b) => ({ value: b.id, label: b.name })) }, { name: "ownershipPct", label: G.pct, required: true, initial: "100" }, { name: "stakeAssetId", label: G.stake, type: "select", nullable: true, options: [{ value: "", label: G.noStake }, ...stakes.map((s) => ({ value: s.id, label: s.name }))] }]} />
        )}
      </section>

      <section className="card p-5 sm:p-6" aria-labelledby="included-h">
        <h2 id="included-h" className="mb-3 text-base font-semibold">
          {t.combined.included} <span className="tabular text-muted">({r.entities.length})</span>
        </h2>
        {r.entities.length === 0 ? (
          <p className="text-sm text-muted">{t.combined.none}</p>
        ) : (
          <ul className="divide-y divide-border" data-testid="combined-workspaces">
            {r.entities.map((w) => (
              <li key={w.id}>
                <Link href={`/app/w/${w.id}`} className="flex items-center gap-3 py-3 hover:opacity-80">
                  <span className="flex size-9 items-center justify-center rounded-xl bg-surface-2 text-muted">
                    {w.kind === "business" ? <Briefcase className="size-4" aria-hidden /> : <User className="size-4" aria-hidden />}
                  </span>
                  <span className="flex-1 text-sm font-medium">{w.name}</span>
                  <span className="chip bg-surface-2 text-muted">{w.kind === "business" ? t.workspace.businessBadge : w.kind === "household" ? t.workspace.householdBadge : t.workspace.personalBadge}</span>
                  <span className="tabular text-xs text-muted">{w.baseCurrency}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function neg(v: string): string {
  return Number(v) === 0 ? v : `-${v}`;
}
