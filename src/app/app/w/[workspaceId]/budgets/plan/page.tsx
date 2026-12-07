import Link from "next/link";
import { ActionButton, JsonForm } from "@/components/capture/BizFinanceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { currentMonthIn } from "@/lib/budget/status";
import { getI18n } from "@/lib/i18n/server";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import {
  annualPlan, applyTemplate, envelopeHistory, envelopes, listPeriodBudgets, listTemplates, monthPlan, monthlyAverages, savingsScenario, suggestAllocation,
} from "@/server/services/budgetplan";
import { workspaceMoneySettings } from "@/server/services/ledger";
import { listCategories, listWorkspacesForUser } from "@/server/services/workspaces";
import { getPageWorkspace } from "../../access";

const TABS = ["month", "year", "envelopes", "periods", "averages", "templates", "scenario"] as const;
type Tab = (typeof TABS)[number];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
type SP = Record<string, string | undefined>;

function N({ v, id, danger }: { v: string | null; id?: string; danger?: boolean }) {
  return <span className={`tabular ${danger ? "text-danger" : ""}`} dir="ltr" data-testid={id}>{v ?? "—"}</span>;
}

/** Budget planning (M12). */
export default async function PlanPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<SP> }) {
  const { ctx, session } = await getPageWorkspace((await params).workspaceId);
  const [{ t, locale }, sp] = await Promise.all([getI18n(), searchParams]);
  const P = t.p5.plan;
  if (!ctx.permissions.has("budgets:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={P.title} />
        <p className="card p-4 text-sm">{t.ops.noAccess}</p>
      </div>
    );
  }
  const { timezone } = await workspaceMoneySettings(ctx);
  const cur = currentMonthIn(timezone);
  const month = sp.month && MONTH.test(sp.month) ? sp.month : cur;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? "") ? (sp.tab as Tab) : "month";
  const ws = ctx.tenantId;
  const canWrite = ctx.permissions.has("budgets:write");
  const raw = (await listCategories(ctx)).filter((c) => !c.archived);
  // Parents first, each followed by its sub-categories.
  const cats = raw.filter((c) => !c.parentId).flatMap((p) => [p, ...raw.filter((c) => c.parentId === p.id)]);
  const name = (x: { nameAr: string; nameEn: string }) => (locale === "ar" ? x.nameAr : x.nameEn);
  const catLabel = (c: (typeof cats)[number]) => `${c.parentId ? "↳ " : ""}${name(c)}`;
  const expOpts = cats.filter((c) => c.kind === "expense").map((c) => ({ value: c.id, label: catLabel(c) }));
  const allOpts = [...cats.filter((c) => c.kind === "expense"), ...cats.filter((c) => c.kind === "income")].map((c) => ({ value: c.id, label: `${c.kind === "income" ? `${P.income} · ` : ""}${catLabel(c)}` }));
  const href = (o: SP) => `?${new URLSearchParams(Object.entries({ tab, month, ...o }).filter(([, v]) => v) as [string, string][]).toString()}`;

  return (
    <div className="space-y-6" data-testid="plan-page">
      <PageHeader title={P.title} subtitle={P.subtitle} />
      <div className="flex gap-2 overflow-x-auto pb-1">
        {TABS.map((x) => <Link key={x} href={href({ tab: x })} className={`chip shrink-0 ${tab === x ? "bg-accent text-white" : "bg-surface-2"}`} data-testid={`plan-tab-${x}`}>{P.tabs[x]}</Link>)}
      </div>
      {(tab === "month" || tab === "envelopes") && (
        <form method="get" className="flex items-end gap-2 text-sm">
          <input type="hidden" name="tab" value={tab} />
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.month}</span><input name="month" type="month" dir="ltr" defaultValue={month} className="field-input" data-testid="plan-month" /></label>
          <button className="btn-secondary" type="submit">{P.run}</button>
        </form>
      )}

      {tab === "month" && <MonthTab />}
      {tab === "year" && <YearTab />}
      {tab === "envelopes" && <EnvelopesTab />}
      {tab === "periods" && <PeriodsTab />}
      {tab === "averages" && <AveragesTab />}
      {tab === "templates" && <TemplatesTab />}
      {tab === "scenario" && <ScenarioTab />}
    </div>
  );

  async function MonthTab() {
    const p = await monthPlan(ctx, month);
    const table = (rows: typeof p.expense, kind: "expense" | "income") => (
      <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid={`plan-${kind}`}>
          <thead className="text-xs text-muted"><tr><th className="py-1 text-start font-medium">{P.category}</th><th className="text-end font-medium">{P.target}</th><th className="text-end font-medium">{P.actual}</th><th className="text-end font-medium">{P.variance}</th><th className="text-end font-medium">{P.variancePct}</th><th className="text-end font-medium">{P.utilization}</th></tr></thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.categoryId} data-testid="plan-row">
                <td className={`py-1.5 ${r.parentId ? "ps-4 text-muted" : ""}`}>{name(r)}{r.source === "children" && <span className="text-xs text-muted"> · {P.children}</span>}{r.source === "snoozed" && <span className="text-xs text-muted"> · {P.snoozed}</span>}</td>
                <td className="text-end"><N v={r.target} id="plan-target" /></td>
                <td className="text-end"><N v={r.actual} /></td>
                <td className="text-end"><N v={r.variance && !r.variance.startsWith("-") && r.variance !== "0.00" ? `+${r.variance}` : r.variance} danger={kind === "expense" && !!r.over && r.over !== "0.00"} id="plan-variance" /></td>
                <td className="text-end"><N v={r.variancePct === null ? null : `${r.variancePct}%`} /></td>
                <td className="text-end"><N v={r.utilization === null ? null : `${r.utilization}%`} id="plan-util" /></td>
              </tr>
            ))}
            <tr className="font-semibold"><td className="py-1.5">{P.total}</td><td className="text-end"><N v={p.totals[kind].target} id={`plan-total-${kind}`} /></td><td className="text-end"><N v={p.totals[kind].actual} /></td><td className="text-end"><N v={p.totals[kind].variance} /></td><td /><td className="text-end"><N v={p.totals[kind].utilization === null ? null : `${p.totals[kind].utilization}%`} /></td></tr>
          </tbody>
        </table>
      </div>
    );
    return (
      <>
        <section className="card space-y-3 p-5"><h2 className="text-base font-semibold">{P.expense} · {p.currency}</h2>{table(p.expense, "expense")}</section>
        <section className="card space-y-3 p-5"><h2 className="text-base font-semibold">{P.income} · {p.currency}</h2>{table(p.income, "income")}</section>
        {canWrite && (
          <section className="card space-y-3 p-5">
            <h2 className="text-base font-semibold">{P.setTarget}</h2>
            <p className="text-xs text-muted">{P.targetNote}</p>
            <JsonForm t={t.p5} path={`/workspaces/${ws}/budget-plan/targets`} method="PUT" testId="target-form" submit={P.save}
              fields={[{ name: "categoryId", label: P.category, type: "select", options: allOpts }, { name: "month", label: P.everyMonth, type: "month", nullable: true }, { name: "amount", label: P.amount, type: "amount", nullable: true }, { name: "snoozed", label: P.snooze, type: "bool" }]} />
          </section>
        )}
      </>
    );
  }

  async function YearTab() {
    const year = Number(sp.year ?? cur.slice(0, 4));
    const y = await annualPlan(ctx, Number.isInteger(year) ? year : Number(cur.slice(0, 4)));
    return (
      <section className="card space-y-3 p-5">
        <form method="get" className="flex items-end gap-2 text-sm"><input type="hidden" name="tab" value="year" />
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.year}</span><input name="year" dir="ltr" inputMode="numeric" defaultValue={y.year} className="field-input w-24" /></label>
          <button className="btn-secondary" type="submit">{P.run}</button>
        </form>
        <table className="w-full text-sm" data-testid="plan-year">
          <thead className="text-xs text-muted"><tr><th className="py-1 text-start font-medium">{P.category}</th><th className="text-end font-medium">{P.annual}</th><th className="text-end font-medium">{P.overrides}</th></tr></thead>
          <tbody className="divide-y divide-border">
            {y.rows.map((r) => <tr key={r.categoryId} data-testid="plan-year-row"><td className={`py-1.5 ${r.parentId ? "ps-4 text-muted" : ""}`}>{r.kind === "income" ? `${P.income} · ` : ""}{name(r)}</td><td className="text-end"><N v={r.annual} id="plan-annual" /></td><td className="text-end tabular">{r.overrides}</td></tr>)}
            <tr className="font-semibold"><td className="py-1.5">{P.expense}</td><td className="text-end"><N v={y.totals.expense} /></td><td /></tr>
            <tr className="font-semibold"><td className="py-1.5">{P.income}</td><td className="text-end"><N v={y.totals.income} /></td><td /></tr>
          </tbody>
        </table>
      </section>
    );
  }

  async function EnvelopesTab() {
    const [e, s, hist] = await Promise.all([envelopes(ctx, month), suggestAllocation(ctx, month), envelopeHistory(ctx, month, 15)]);
    const envOpts = e.rows.map((r) => ({ value: r.categoryId, label: name(r) }));
    return (
      <>
        <section className="card space-y-3 p-5">
          <div className="grid grid-cols-3 gap-3 text-sm">
            <div className="rounded-xl border border-border p-3"><div className="text-xs text-muted">{P.available}</div><div className="text-lg font-semibold"><N v={e.available} id="env-available" /></div></div>
            <div className="rounded-xl border border-border p-3"><div className="text-xs text-muted">{P.assigned}</div><div className="text-lg font-semibold"><N v={e.assigned} id="env-assigned" /></div></div>
            <div className="rounded-xl border border-border p-3"><div className="text-xs text-muted">{P.unassigned}</div><div className="text-lg font-semibold"><N v={e.unassigned} id="env-unassigned" /></div></div>
          </div>
          <p className="text-xs text-muted">{P.envNote}</p>
          <table className="w-full text-sm" data-testid="env-table">
            <thead className="text-xs text-muted"><tr><th className="py-1 text-start font-medium">{P.category}</th><th className="text-end font-medium">{P.target}</th><th className="text-end font-medium">{P.allocated}</th><th className="text-end font-medium">{P.spent}</th><th className="text-end font-medium">{P.left}</th><th className="text-end font-medium">{P.policy}</th></tr></thead>
            <tbody className="divide-y divide-border">
              {e.rows.map((r) => <tr key={r.categoryId} data-testid="env-row"><td className="py-1.5">{name(r)}</td><td className="text-end"><N v={r.target} /></td><td className="text-end"><N v={r.allocated} id="env-allocated" /></td><td className="text-end"><N v={r.spent} /></td><td className="text-end"><N v={r.left} danger={r.left.startsWith("-")} /></td><td className="text-end text-xs">{P.policies[r.policy]}{r.refill ? ` ${r.refill}` : ""}</td></tr>)}
            </tbody>
          </table>
        </section>
        {canWrite && (
          <section className="card space-y-4 p-5">
            <JsonForm t={t.p5} path={`/workspaces/${ws}/budget-plan/envelopes`} testId="env-allocate" submit={P.allocate} fixed={{ month }}
              fields={[{ name: "categoryId", label: P.category, type: "select", options: expOpts }, { name: "amount", label: P.amount, type: "amount", required: true }]} />
            <JsonForm t={t.p5} path={`/workspaces/${ws}/budget-plan/envelopes`} testId="env-add" submit={P.addToEnvelope} fixed={{ month, mode: "add" }}
              fields={[{ name: "categoryId", label: P.category, type: "select", options: expOpts }, { name: "amount", label: P.amount, type: "amount", required: true }]} />
            {envOpts.length > 1 && (
              <JsonForm t={t.p5} path={`/workspaces/${ws}/budget-plan/envelopes/move`} testId="env-move" submit={P.move} fixed={{ month }}
                fields={[{ name: "fromCategoryId", label: P.from, type: "select", options: envOpts }, { name: "toCategoryId", label: P.to, type: "select", options: [...envOpts.slice(1), envOpts[0]] }, { name: "amount", label: P.amount, type: "amount", required: true }]} />
            )}
            <div className="space-y-2 border-t border-border pt-3 text-sm">
              <h3 className="font-semibold">{P.suggest}</h3>
              {s.items.length === 0 ? <p className="text-muted" data-testid="env-suggest-none">{P.nothing}</p> : (
                <>
                  <ul data-testid="env-suggest">{s.items.map((i) => <li key={i.categoryId}>{name(i)}: <N v={`+${i.add}`} /></li>)}</ul>
                  <ActionButton t={t.p5} path={`/workspaces/${ws}/budget-plan/envelopes/apply`} body={{ month }} label={P.apply} testId="env-apply" className="btn-primary text-sm" />
                </>
              )}
            </div>
            <div className="space-y-2 border-t border-border pt-3">
              <JsonForm t={t.p5} path={`/workspaces/${ws}/budget-plan/envelopes/policy`} testId="env-policy" submit={P.setPolicy}
                fields={[{ name: "categoryId", label: P.category, type: "select", options: expOpts }, { name: "policy", label: P.policy, type: "select", options: (["reset", "carry", "refill"] as const).map((x) => ({ value: x, label: P.policies[x] })) }, { name: "refill", label: P.refill, type: "amount", nullable: true }]} />
              <ActionButton t={t.p5} path={`/workspaces/${ws}/budget-plan/envelopes/rollover`} body={{ month }} label={P.close} testId="env-rollover" />
            </div>
          </section>
        )}
        <section className="card space-y-2 p-5" data-testid="env-history">
          <h3 className="font-semibold">{P.history}</h3>
          {hist.length === 0 ? <p className="text-sm text-muted">{P.nothing}</p> : (
            <ul className="divide-y divide-border text-sm">
              {hist.map((h, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-2 py-1.5" data-testid="env-history-row">
                  <span>
                    {h.actor ?? "—"} · {h.action === "moved" ? `${h.from ? name(h.from) : "—"} ← ${h.to ? name(h.to) : "—"}` : h.category ? name(h.category) : "—"}
                    {h.mode === "add" && <span className="text-xs text-muted"> (+)</span>}
                  </span>
                  <span className="text-xs text-muted"><span dir="ltr" className="tabular">{h.before !== null ? `${h.before} → ` : ""}{h.after}</span> · {h.at.slice(0, 16).replace("T", " ")}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </>
    );
  }

  async function PeriodsTab() {
    const list = await listPeriodBudgets(ctx);
    return (
      <section className="card space-y-3 p-5">
        <p className="text-xs text-muted">{P.periodNote}</p>
        <ul className="divide-y divide-border text-sm" data-testid="period-list">
          {list.map((b) => (
            <li key={b.id} className="flex flex-wrap justify-between gap-2 py-2" data-testid="period-row">
              <span>{P.periodKinds[b.period]} · {name(b)} <span className="text-xs text-muted" dir="ltr">{b.startDate} → {b.endDate}</span></span>
              <span className="text-xs"><N v={b.spent} /> / <N v={b.budget} /> · <N v={b.utilization === null ? null : `${b.utilization}%`} id="period-util" /></span>
            </li>
          ))}
        </ul>
        {canWrite && (
          <JsonForm t={t.p5} path={`/workspaces/${ws}/budget-plan/periods`} testId="period-form" submit={P.addPeriod}
            fields={[{ name: "categoryId", label: P.category, type: "select", options: expOpts }, { name: "period", label: P.month, type: "select", options: (["week", "year", "custom"] as const).map((x) => ({ value: x, label: P.periodKinds[x] })) }, { name: "startDate", label: P.start, type: "date", required: true }, { name: "endDate", label: P.end, type: "date", nullable: true }, { name: "amount", label: P.amount, type: "amount", required: true }]} />
        )}
      </section>
    );
  }

  async function AveragesTab() {
    const from = sp.from && MONTH.test(sp.from) ? sp.from : `${Number(cur.slice(0, 4)) - (Number(cur.slice(5)) <= 3 ? 1 : 0)}-${String(((Number(cur.slice(5)) + 8) % 12) + 1).padStart(2, "0")}`;
    const to = sp.to && MONTH.test(sp.to) && sp.to >= from ? sp.to : cur;
    const a = await monthlyAverages(ctx, from, to);
    return (
      <section className="card space-y-3 p-5">
        <form method="get" className="flex flex-wrap items-end gap-2 text-sm"><input type="hidden" name="tab" value="averages" />
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.from}</span><input name="from" type="month" dir="ltr" defaultValue={from} className="field-input" /></label>
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.to}</span><input name="to" type="month" dir="ltr" defaultValue={to} className="field-input" /></label>
          <button className="btn-secondary" type="submit">{P.run}</button>
        </form>
        <p className="text-xs text-muted">{P.avgNote} ({a.months} {P.months})</p>
        <table className="w-full text-sm" data-testid="avg-table">
          <thead className="text-xs text-muted"><tr><th className="py-1 text-start font-medium">{P.category}</th><th className="text-end font-medium">{P.total}</th><th className="text-end font-medium">{P.average}</th></tr></thead>
          <tbody className="divide-y divide-border">{a.rows.map((r) => <tr key={r.categoryId}><td className="py-1.5">{r.kind === "income" ? `${P.income} · ` : ""}{name(r)}</td><td className="text-end"><N v={r.total} /></td><td className="text-end"><N v={r.average} /></td></tr>)}</tbody>
        </table>
      </section>
    );
  }

  async function TemplatesTab() {
    const list = await listTemplates(ctx);
    const wss = (await listWorkspacesForUser(session.user.id)).map((w) => ({ value: w.id, label: w.displayName }));
    const tpl = list.find((x) => x.id === sp.tpl);
    const tMonth = sp.tm && MONTH.test(sp.tm) ? sp.tm : month;
    const tWs = sp.tw ?? ws;
    let preview: Awaited<ReturnType<typeof applyTemplate>> | null = null;
    if (tpl) {
      try {
        const dst = tWs === ws ? ctx : await requireWorkspaceAccess(session.user.id, tWs, "budgets:read");
        preview = await applyTemplate(ctx, tpl.id, dst, tMonth, false);
      } catch {
        preview = null;
      }
    }
    return (
      <section className="card space-y-4 p-5">
        <p className="text-xs text-muted">{P.templateNote}</p>
        {canWrite && <JsonForm t={t.p5} path={`/workspaces/${ws}/budget-plan/templates`} testId="tpl-save" submit={P.saveTemplate} fixed={{ month }} fields={[{ name: "name", label: P.templateName, required: true }]} />}
        <ul className="divide-y divide-border text-sm">
          {list.map((x) => (
            <li key={x.id} className="space-y-2 py-2" data-testid="tpl-row">
              <div className="font-medium">{x.name} <span className="text-xs text-muted">· {x.count}</span></div>
              <form method="get" className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="tab" value="templates" /><input type="hidden" name="tpl" value={x.id} />
                <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.applyTo}</span><input name="tm" type="month" dir="ltr" defaultValue={tMonth} className="field-input" data-testid="tpl-month" /></label>
                <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.workspace}</span><select name="tw" defaultValue={tWs} className="field-input appearance-auto">{wss.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}</select></label>
                <button className="btn-secondary" type="submit" data-testid="tpl-preview">{P.preview}</button>
              </form>
              {tpl?.id === x.id && preview && (
                <div className="space-y-2 rounded-xl bg-surface-2 p-3" data-testid="tpl-preview-box">
                  <ul>{preview.items.map((i, k) => <li key={k}>{name(i)}: <N v={i.amount} /> · <span className={i.matched ? "text-success" : "text-danger"}>{i.matched ? P.matched : P.unmatched}</span></li>)}</ul>
                  {canWrite && <ActionButton t={t.p5} path={`/workspaces/${ws}/budget-plan/templates/${x.id}`} body={{ month: tMonth, workspaceId: tWs, apply: true }} label={P.applyNow} testId="tpl-apply" className="btn-primary text-sm" />}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    );
  }

  async function ScenarioTab() {
    const from = sp.from && DATE.test(sp.from) ? sp.from : `${cur}-01`;
    const to = sp.to && DATE.test(sp.to) && sp.to >= from ? sp.to : `${cur.slice(0, 4)}-12-31`;
    const goal = sp.goal && /^\d+([.,]\d+)?$/.test(sp.goal) ? sp.goal : null;
    const s = goal ? await savingsScenario(ctx, { from, to, savingsTarget: goal }) : null;
    return (
      <section className="card space-y-3 p-5">
        <form method="get" className="flex flex-wrap items-end gap-2 text-sm"><input type="hidden" name="tab" value="scenario" />
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.from}</span><input name="from" type="date" dir="ltr" defaultValue={from} className="field-input" /></label>
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.to}</span><input name="to" type="date" dir="ltr" defaultValue={to} className="field-input" /></label>
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{P.savingsTarget}</span><input name="goal" dir="ltr" inputMode="decimal" defaultValue={goal ?? ""} className="field-input" data-testid="scn-goal" /></label>
          <button className="btn-secondary" type="submit" data-testid="scn-run">{P.run}</button>
        </form>
        {s && (
          <>
            <table className="w-full text-sm" data-testid="scn-table">
              <thead className="text-xs text-muted"><tr><th className="py-1 text-start font-medium">{P.month}</th><th className="text-end font-medium">{P.days}</th><th className="text-end font-medium">{P.income}</th><th className="text-end font-medium">{P.expense}</th><th className="text-end font-medium">{P.planned}</th><th className="text-end font-medium">{P.savingsTarget}</th></tr></thead>
              <tbody className="divide-y divide-border">
                {s.rows.map((r) => <tr key={r.month}><td className="py-1.5" dir="ltr">{r.month}</td><td className="text-end tabular" dir="ltr">{r.share}</td><td className="text-end"><N v={r.income} /></td><td className="text-end"><N v={r.expense} /></td><td className="text-end"><N v={r.savings} /></td><td className="text-end"><N v={r.savingsTarget} /></td></tr>)}
                <tr className="font-semibold"><td className="py-1.5" colSpan={2}>{P.total}</td><td className="text-end"><N v={s.income} /></td><td className="text-end"><N v={s.expense} /></td><td className="text-end"><N v={s.plannedSavings} id="scn-planned" /></td><td className="text-end"><N v={s.savingsTarget} /></td></tr>
              </tbody>
            </table>
            <p className="text-sm">{P.gap}: <N v={s.gap} danger={!s.meets} /> · <span className={s.meets ? "text-success" : "text-danger"} data-testid="scn-verdict">{s.meets ? P.meets : P.misses}</span></p>
            <p className="text-xs text-muted" dir="ltr">{s.rule}</p>
          </>
        )}
      </section>
    );
  }
}
