import Link from "next/link";
import { ScenarioForm, SnapshotButton } from "@/components/capture/ForecastUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { todayIn } from "@/lib/capture/parse";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { breakEven, buildForecast, forecastAccuracy, goalFeasibility, HORIZONS, listScenarios, runway } from "@/server/services/forecast";
import { listGoals } from "@/server/services/goals";
import { workspaceMoneySettings } from "@/server/services/ledger";
import { getPageWorkspace } from "../access";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const AMT = /^\d{1,13}([.,]\d{1,3})?$/;
const UUID = /^[0-9a-f-]{36}$/;
type SP = Record<string, string | undefined>;

export default async function ForecastPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<SP> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ t }, sp] = await Promise.all([getI18n(), searchParams]);
  const F = t.p5.forecast;
  if (!ctx.permissions.has("reports:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={F.title} />
        <p className="card p-4 text-sm">{F.noPermission}</p>
      </div>
    );
  }
  const settings = await workspaceMoneySettings(ctx);
  const today = todayIn(settings.timezone);
  const horizon = (sp.horizon && sp.horizon in HORIZONS ? sp.horizon : "d30") as keyof typeof HORIZONS;
  const endDate = sp.endDate && DATE.test(sp.endDate) && sp.endDate >= today ? sp.endDate : null;
  const scenarioId = sp.scenarioId && UUID.test(sp.scenarioId) ? sp.scenarioId : null;
  const [scenarios, accuracy, goalsList] = await Promise.all([listScenarios(ctx), forecastAccuracy(ctx), ctx.permissions.has("budgets:read") ? listGoals(ctx).then((r) => r.items) : Promise.resolve([])]);
  const known = scenarioId && scenarios.some((s) => s.id === scenarioId) ? scenarioId : null;
  const [f, rw] = await Promise.all([
    buildForecast(ctx, { horizon, endDate, scenarioId: known }),
    runway(ctx, { cash: sp.cash && AMT.test(sp.cash) ? sp.cash : null, burn: sp.burn && AMT.test(sp.burn) ? sp.burn : null }),
  ]);
  const be = sp.fixed && AMT.test(sp.fixed) && sp.margin ? breakEven(sp.fixed, sp.margin, settings.base) : null;
  const goal = sp.goalId && UUID.test(sp.goalId) && sp.monthly && AMT.test(sp.monthly) ? await goalFeasibility(ctx, sp.goalId, sp.monthly).catch(() => null) : null;
  const canWrite = ctx.permissions.has("budgets:write");
  const qs = (extra: Record<string, string>) => `?${new URLSearchParams({ ...(known ? { scenarioId: known } : {}), ...extra }).toString()}`;
  return (
    <div className="space-y-6" data-testid="forecast-page">
      <PageHeader title={F.title} subtitle={F.subtitle} />
      <form method="get" className="card flex flex-wrap items-end gap-3 p-4 text-sm">
        <div className="flex flex-wrap gap-2">
          {(Object.keys(HORIZONS) as (keyof typeof HORIZONS)[]).map((h) => (
            <Link key={h} href={qs({ horizon: h })} className={`chip ${!endDate && h === horizon ? "bg-accent text-white" : "bg-surface-2"}`} data-testid={`fc-h-${h}`}>{F.horizons[h]}</Link>
          ))}
        </div>
        <label>{F.endDate}<input name="endDate" type="date" dir="ltr" defaultValue={endDate ?? ""} className="field-input" /></label>
        <label>{F.scenario}
          <select name="scenarioId" defaultValue={known ?? ""} className="field-input appearance-auto" data-testid="fc-scenario">
            <option value="">{F.none}</option>
            {scenarios.map((s) => <option key={s.id} value={s.id}>{s.name} ({F.variants[s.variant]})</option>)}
          </select>
        </label>
        <button className="btn-secondary" type="submit" data-testid="fc-show">{F.show}</button>
      </form>
      <div className="grid grid-cols-2 gap-3 text-sm lg:grid-cols-5">
        {([[F.opening, f.opening, "fc-opening"], [F.projectedIn, f.projectedIn, "fc-in"], [F.projectedOut, f.projectedOut, "fc-out"], [F.closing, f.closing, "fc-closing"], [F.minimum, `${f.minimum.balance} (${f.minimum.date})`, "fc-min"]] as const).map(([k, v, id]) => (
          <div key={id} className="card p-4"><p className="text-xs text-muted">{k}</p><p className="mt-1 font-bold tabular" data-testid={id}>{v}</p></div>
        ))}
      </div>
      <p className={`text-sm ${f.shortfall ? "text-danger" : "text-muted"}`} data-testid="fc-shortfall">
        {f.shortfall ? fmt(F.shortfall, { date: f.shortfall.date, balance: f.shortfall.balance, reserve: f.reserve, deficit: f.shortfall.deficit }) : F.noShortfall}
      </p>
      {f.excluded.length > 0 && <p className="text-xs text-muted">{fmt(F.excluded, { list: f.excluded.join("، ") })}</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card overflow-x-auto p-4 text-sm" data-testid="fc-buckets">
          <table className="w-full">
            <thead><tr><th className="text-start">{F.period}</th><th className="text-end">{F.in}</th><th className="text-end">{F.out}</th><th className="text-end">{F.balance}</th></tr></thead>
            <tbody>
              {f.buckets.map((b) => (
                <tr key={b.start} data-testid="fc-bucket"><td>{b.start === b.end ? b.start : `${b.start} → ${b.end}`}</td><td className="text-end">{b.in}</td><td className="text-end">{b.out}</td><td className={`text-end ${b.closing.startsWith("-") ? "text-danger" : ""}`}>{b.closing}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="card p-4 text-sm" data-testid="fc-items">
          <h2 className="mb-2 font-semibold">{F.items}</h2>
          <ul className="space-y-1">
            {f.items.map((i, k) => (
              <li key={k} className="flex justify-between gap-2" data-testid="fc-item" data-status={i.status}>
                <span>{i.date} · {i.label} <span className="chip bg-surface-2 text-xs">{F.statuses[i.status]}{i.weightPct != null && i.weightPct !== 100 ? ` ${i.weightPct}%` : ""}</span>{i.overdue ? <span className="text-xs text-danger"> {F.overdue}</span> : null}</span>
                <span className={`tabular ${i.amountMinor < 0n ? "text-danger" : ""}`}>{i.amount}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <form method="get" className="card space-y-2 p-4 text-sm" data-testid="fc-runway">
          <h2 className="font-semibold">{F.runway}</h2>
          <p data-testid="fc-runway-result">{rw.months === null ? F.runwayNa : fmt(F.runwayResult, { months: rw.months, cash: rw.cash, burn: rw.monthlyBurn })}</p>
          <div className="flex gap-2">
            <input name="cash" className="input w-24" inputMode="decimal" placeholder={F.cash} defaultValue={sp.cash ?? ""} />
            <input name="burn" className="input w-24" inputMode="decimal" placeholder={F.burn} defaultValue={sp.burn ?? ""} />
            <button className="btn-secondary" type="submit">{F.calc}</button>
          </div>
        </form>
        <form method="get" className="card space-y-2 p-4 text-sm" data-testid="fc-breakeven">
          <h2 className="font-semibold">{F.breakEven}</h2>
          {be && <p data-testid="fc-breakeven-result" className={be.valid ? "" : "text-danger"}>{be.valid ? fmt(F.breakEvenResult, { revenue: be.revenue }) : be.error}</p>}
          <div className="flex gap-2">
            <input name="fixed" className="input w-24" inputMode="decimal" placeholder={F.fixed} defaultValue={sp.fixed ?? ""} data-testid="fc-fixed" />
            <input name="margin" className="input w-20" inputMode="decimal" placeholder={F.margin} defaultValue={sp.margin ?? ""} data-testid="fc-margin" />
            <button className="btn-secondary" type="submit" data-testid="fc-breakeven-calc">{F.calc}</button>
          </div>
        </form>
        {goalsList.length > 0 && (
          <form method="get" className="card space-y-2 p-4 text-sm" data-testid="fc-goal">
            <h2 className="font-semibold">{F.goal}</h2>
            {goal && (
              <>
                <p>{fmt(F.goalPlanned, { date: goal.planned.expectedDate ?? "—" })}</p>
                <p className="text-muted">{fmt(F.goalLimited, { surplus: goal.cashLimited.averageSurplus, date: goal.cashLimited.expectedDate ?? "—" })}</p>
              </>
            )}
            <div className="flex gap-2">
              <select name="goalId" className="input" defaultValue={sp.goalId ?? ""}>
                {goalsList.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
              <input name="monthly" className="input w-24" inputMode="decimal" placeholder={F.goalMonthly} defaultValue={sp.monthly ?? ""} />
              <button className="btn-secondary" type="submit">{F.calc}</button>
            </div>
          </form>
        )}
      </div>
      {canWrite && <ScenarioForm t={t.p5} workspaceId={ctx.tenantId} today={today} />}
      <section className="card space-y-2 p-4 text-sm" data-testid="fc-accuracy">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{F.accuracy}</h2>
          {canWrite && <SnapshotButton t={t.p5} workspaceId={ctx.tenantId} endDate={f.end} scenarioId={known} />}
        </div>
        {accuracy.length > 0 && (
          <table className="w-full">
            <thead><tr><th className="text-start">{F.scenario}</th><th className="text-start">{F.date}</th><th className="text-end">{F.projected}</th><th className="text-end">{F.actual}</th><th className="text-end">{F.difference}</th></tr></thead>
            <tbody>
              {accuracy.map((a) => <tr key={a.id} data-testid="fc-acc-row"><td>{a.scenario}</td><td>{a.takenOn} → {a.endDate}</td><td className="text-end">{a.projected}</td><td className="text-end">{a.actual ?? F.pending}</td><td className="text-end">{a.difference ?? "—"}</td></tr>)}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
