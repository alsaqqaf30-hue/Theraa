import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { forecastScenarios, forecastSnapshots, type ForecastAssumptions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { listPlans } from "./bnpl";
import { listDocs } from "./business";
import { goalScenario } from "./goals";
import { listCards } from "./cards";
import { occurrencesInRange } from "./commitments";
import { parseAmountMinor, workspaceMoneySettings } from "./ledger";
import { addMonths, amortize, dueInstallmentsBetween, parseRateBp } from "./loans";
import { analytics } from "./reports";

/**
 * Cash forecast (M23). Opening = liquid cash today (bank, savings, cash, digital wallets, debit cards).
 * Scheduled items come from the records that already hold them, each once:
 *   commitments (planned/overdue occurrences only, so a paid one drops out), loan installments,
 *   unpaid BNPL installments, the unpaid balance of the latest card statement, open invoices and bills.
 * Estimates and what-if items come only from the chosen scenario's assumptions and are labelled as such.
 * Overdue items are placed on today. Nothing here posts. Base-currency items only; others are listed as excluded.
 */

const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const invalid = (path: string, message: string) => validationFailed([{ path: [path], message, code: "invalid" }]);
const LIQUID = ["bank_current", "bank_savings", "cash_wallet", "digital_wallet", "debit_card"] as const;
const pctOf = (minor: bigint, pct: number) => BigInt(Math.round(Number(minor) * pct / 100));
const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export type ForecastStatus = "scheduled" | "estimate" | "what_if";
export interface ForecastItem {
  date: string;
  source: "commitment" | "loan" | "bnpl" | "card" | "invoice" | "bill" | "estimate" | "what_if";
  status: ForecastStatus;
  label: string;
  amountMinor: bigint; // + in, − out
  overdue?: boolean;
  weightPct?: number;
}

export async function liquidCash(ctx: WorkspaceContext, asOf: string) {
  const rows = (await getDb().execute(sql`
    select coalesce(sum(case when l.direction = 'debit' then l.functional_amount_minor else -l.functional_amount_minor end), 0)::text as s
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join financial_accounts fa on fa.ledger_account_id = l.ledger_account_id and fa.tenant_id = l.tenant_id
    where l.tenant_id = ${ctx.tenantId} and e.finalized_at is not null and e.entry_date <= ${asOf}
      and fa.kind in (${sql.join(LIQUID.map((k) => sql`${k}`), sql`, `)})`)) as unknown as { s: string }[];
  return BigInt(rows[0]?.s ?? "0");
}

export const HORIZONS = { d7: 7, d30: 30, d90: 90, m12: 365 } as const;

function cleanAssumptions(a: ForecastAssumptions | null | undefined, base: CurrencyCode) {
  const amt = (v: string | null | undefined, path: string) => (v && Number(v.replace(",", ".")) !== 0 ? parseAmountMinor(v, base, path) : 0n);
  const num = (v: string | null | undefined, path: string, min = -100, max = 1000) => {
    if (v == null || v === "") return 0;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw invalid(path, `Enter a percentage between ${min} and ${max}`);
    return n;
  };
  const season = a?.seasonality ?? null;
  if (season && (season.length !== 12 || season.some((x) => !Number.isFinite(x) || x < 0 || x > 500))) throw invalid("seasonality", "Twelve multipliers between 0 and 500%");
  const conf = a?.confidencePct ?? { high: 90, medium: 50, low: 20 };
  for (const k of ["high", "medium", "low"] as const) if (!(conf[k] >= 0 && conf[k] <= 100)) throw invalid(`confidencePct.${k}`, "0-100%");
  return {
    monthlyIncome: amt(a?.monthlyIncome, "monthlyIncome"),
    monthlyExpense: amt(a?.monthlyExpense, "monthlyExpense"),
    incomeGrowthPct: num(a?.incomeGrowthPct, "incomeGrowthPct"),
    expenseChangePct: num(a?.expenseChangePct, "expenseChangePct"),
    seasonality: season,
    weightReceivables: !!a?.weightReceivables,
    confidencePct: conf,
    reserve: amt(a?.reserve, "reserve"),
    whatIf: (a?.whatIf ?? []).slice(0, 20),
  };
}

export async function buildForecast(ctx: WorkspaceContext, opts: { horizon?: keyof typeof HORIZONS | null; endDate?: string | null; assumptions?: ForecastAssumptions | null; scenarioId?: string | null }) {
  assertPermission(ctx, "reports:read");
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const end = opts.endDate ?? addDays(today, HORIZONS[opts.horizon ?? "d30"]);
  if (end < today) throw invalid("endDate", "Choose a future date");
  if (daysBetween(today, end) > 731) throw invalid("endDate", "Up to two years ahead");
  let assumptionsIn = opts.assumptions ?? null;
  let scenarioName = "بدون افتراضات";
  if (opts.scenarioId) {
    const s = await getScenario(ctx, opts.scenarioId);
    assumptionsIn = s.assumptions;
    scenarioName = s.name;
  }
  const A = cleanAssumptions(assumptionsIn, base);
  const opening = await liquidCash(ctx, today);
  const items: ForecastItem[] = [];
  const excluded: string[] = [];
  const when = (d: string) => (d < today ? today : d);
  const monthsAhead = (d: string) => (Number(d.slice(0, 4)) - Number(today.slice(0, 4))) * 12 + Number(d.slice(5, 7)) - Number(today.slice(5, 7));
  const growIncome = (minor: bigint, d: string) => (A.incomeGrowthPct ? BigInt(Math.round(Number(minor) * (1 + A.incomeGrowthPct / 100) ** monthsAhead(d))) : minor);
  const changeExpense = (minor: bigint) => (A.expenseChangePct ? minor + pctOf(minor, A.expenseChangePct) : minor);

  // Commitments: planned and overdue occurrences only (paid / drafted-and-posted / skipped drop out).
  if (ctx.permissions.has("budgets:read")) {
    const occ = await occurrencesInRange(ctx, addDays(today, -62), end);
    for (const o of occ.items) {
      if (o.state !== "planned" && o.state !== "overdue" && o.state !== "drafted") continue;
      const d = o.movedTo ?? o.dueDate;
      if (d > end) continue;
      if (o.currency !== base) {
        excluded.push(`${o.name} (${o.currency})`);
        continue;
      }
      const m = parseAmountMinor(o.amount, base);
      items.push({ date: when(d), source: "commitment", status: "scheduled", label: o.name, amountMinor: o.kind === "income" ? growIncome(m, d) : -changeExpense(m), overdue: d < today });
    }
  }
  for (const l of await dueInstallmentsBetween(ctx, addDays(today, -366), end, { all: true })) {
    if (l.currency !== base) continue;
    const m = parseAmountMinor(l.payment, base);
    items.push({ date: when(l.dueDate), source: "loan", status: "scheduled", label: `${l.direction === "borrowed" ? "قسط" : "تحصيل"} ${l.counterparty} #${l.no}`, amountMinor: l.direction === "borrowed" ? -m : m, overdue: l.dueDate < today });
  }
  for (const p of await listPlans(ctx)) {
    if (p.currency !== base) continue;
    for (const i of p.installments) {
      if (i.state === "paid" || i.state === "settled" || i.dueDate > end) continue;
      items.push({ date: when(i.dueDate), source: "bnpl", status: "scheduled", label: `${p.provider} #${i.no}`, amountMinor: -(i.amountMinor + i.feeMinor), overdue: i.dueDate < today });
    }
  }
  for (const c of await listCards(ctx)) {
    const s = c.statement;
    if (!s || s.fullRemainingMinor <= 0n || s.dueDate > end || c.currency !== base) continue;
    items.push({ date: when(s.dueDate), source: "card", status: "scheduled", label: `${c.name}`, amountMinor: -s.fullRemainingMinor, overdue: s.dueDate < today });
  }
  if (ctx.permissions.has("transactions:read")) {
    for (const kind of ["invoice", "bill"] as const) {
      for (const d of await listDocs(ctx, kind)) {
        if (d.outstandingMinor <= 0n) continue;
        const date = d.expectedDate ?? d.dueDate;
        if (date > end) continue;
        const weight = kind === "invoice" && A.weightReceivables ? A.confidencePct[d.confidence] : 100;
        const amount = weight === 100 ? d.outstandingMinor : pctOf(d.outstandingMinor, weight);
        items.push({ date: when(date), source: kind, status: weight === 100 ? "scheduled" : "estimate", label: `${d.number} · ${d.partyName}`, amountMinor: kind === "invoice" ? amount : -amount, overdue: date < today, weightPct: weight });
      }
    }
  }
  // Estimates: per calendar month in the horizon, pro-rated for partial months, placed on the month's last day (or the end date).
  if (A.monthlyIncome || A.monthlyExpense) {
    let cursor = addDays(today, 1);
    while (cursor <= end) {
      const month = cursor.slice(0, 7);
      const stop = lastDay(month) < end ? lastDay(month) : end;
      const days = BigInt(daysBetween(cursor, stop) + 1);
      const dim = BigInt(Number(lastDay(month).slice(8, 10)));
      const season = A.seasonality ? A.seasonality[Number(month.slice(5, 7)) - 1] : 100;
      if (A.monthlyIncome) items.push({ date: stop, source: "estimate", status: "estimate", label: "دخل تقديري", amountMinor: pctOf(growIncome((A.monthlyIncome * days) / dim, stop), season) });
      if (A.monthlyExpense) items.push({ date: stop, source: "estimate", status: "estimate", label: "مصروف تقديري", amountMinor: -changeExpense((A.monthlyExpense * days) / dim) });
      cursor = addDays(stop, 1);
    }
  }
  // What-if (F13): hypothetical only.
  for (const [i, w] of A.whatIf.entries()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(w.date)) throw invalid(`whatIf.${i}.date`, "YYYY-MM-DD");
    const m = parseAmountMinor(w.amount, base, `whatIf.${i}.amount`);
    const months = Math.max(1, Math.min(360, Number(w.months ?? 1)));
    if (w.type === "purchase" || w.type === "income") {
      if (w.date <= end) items.push({ date: when(w.date), source: "what_if", status: "what_if", label: w.label, amountMinor: w.type === "income" ? m : -m });
    } else if (w.type === "expense") {
      for (let k = 0; k < months; k++) {
        const d = addMonths(w.date, k);
        if (d > end) break;
        items.push({ date: when(d), source: "what_if", status: "what_if", label: w.label, amountMinor: -m });
      }
    } else {
      if (w.date <= end) items.push({ date: when(w.date), source: "what_if", status: "what_if", label: `${w.label} (استلام)`, amountMinor: m });
      const dates = Array.from({ length: months }, (_, k) => ({ no: k + 1, dueDate: addMonths(w.date, k + 1) }));
      for (const r of amortize(m, w.ratePct ? parseRateBp(w.ratePct) : 0, dates)) {
        if (r.dueDate > end) break;
        items.push({ date: r.dueDate, source: "what_if", status: "what_if", label: `${w.label} (قسط ${r.no})`, amountMinor: -r.paymentMinor });
      }
    }
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || Number(b.amountMinor - a.amountMinor));

  // Running balance, minimum and first shortfall below the reserve.
  let bal = opening;
  let min = opening;
  let minDate = today;
  let shortfall: { date: string; balance: string; deficit: string } | null = opening < A.reserve ? { date: today, balance: dec(opening, base), deficit: dec(A.reserve - opening, base) } : null;
  for (const it of items) {
    bal += it.amountMinor;
    if (bal < min) {
      min = bal;
      minDate = it.date;
    }
    if (!shortfall && bal < A.reserve) shortfall = { date: it.date, balance: dec(bal, base), deficit: dec(A.reserve - bal, base) };
  }
  // Buckets (F02): daily up to 31 days, weekly up to 92, then monthly.
  const span = daysBetween(today, end);
  const step = span <= 31 ? "day" : span <= 92 ? "week" : "month";
  const buckets: { start: string; end: string; in: string; out: string; closing: string }[] = [];
  let cursor = today;
  let running = opening;
  while (cursor <= end) {
    const stop = step === "day" ? cursor : step === "week" ? (addDays(cursor, 6) < end ? addDays(cursor, 6) : end) : lastDay(cursor.slice(0, 7)) < end ? lastDay(cursor.slice(0, 7)) : end;
    const inside = items.filter((i) => i.date >= cursor && i.date <= stop);
    const inn = inside.filter((i) => i.amountMinor > 0n).reduce((s, i) => s + i.amountMinor, 0n);
    const out = inside.filter((i) => i.amountMinor < 0n).reduce((s, i) => s - i.amountMinor, 0n);
    running += inn - out;
    buckets.push({ start: cursor, end: stop, in: dec(inn, base), out: dec(out, base), closing: dec(running, base) });
    cursor = addDays(stop, 1);
  }
  const totalIn = items.filter((i) => i.amountMinor > 0n).reduce((s, i) => s + i.amountMinor, 0n);
  const totalOut = items.filter((i) => i.amountMinor < 0n).reduce((s, i) => s - i.amountMinor, 0n);
  return {
    today, end, currency: base, scenario: scenarioName, step,
    opening: dec(opening, base), openingMinor: opening,
    projectedIn: dec(totalIn, base), projectedOut: dec(totalOut, base), projectedInMinor: totalIn, projectedOutMinor: totalOut,
    closing: dec(opening + totalIn - totalOut, base), closingMinor: opening + totalIn - totalOut,
    minimum: { balance: dec(min, base), date: minDate },
    reserve: dec(A.reserve, base),
    shortfall,
    items: items.map((i) => ({ ...i, amount: dec(i.amountMinor, base) })),
    buckets,
    excluded,
    assumptions: assumptionsIn ?? {},
  };
}

// ------------------------------------------------------------------ scenarios (F06-F08, F13)

export async function listScenarios(ctx: WorkspaceContext) {
  assertPermission(ctx, "reports:read");
  return getDb().select().from(forecastScenarios).where(eq(forecastScenarios.tenantId, ctx.tenantId)).orderBy(asc(forecastScenarios.variant), asc(forecastScenarios.name));
}

export async function getScenario(ctx: WorkspaceContext, id: string) {
  const [s] = await getDb().select().from(forecastScenarios).where(and(eq(forecastScenarios.id, id), eq(forecastScenarios.tenantId, ctx.tenantId)));
  if (!s) throw notFound("Scenario not found");
  return s;
}

export async function saveScenario(ctx: WorkspaceContext, input: { id?: string | null; name: string; variant: "base" | "best" | "worst" | "custom"; assumptions: ForecastAssumptions }, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  const { base } = await workspaceMoneySettings(ctx);
  cleanAssumptions(input.assumptions, base); // validate
  const name = input.name.trim();
  try {
    if (input.id) {
      const [s] = await getDb().update(forecastScenarios).set({ name, variant: input.variant, assumptions: input.assumptions, updatedAt: new Date() }).where(and(eq(forecastScenarios.id, input.id), eq(forecastScenarios.tenantId, ctx.tenantId))).returning();
      if (!s) throw notFound("Scenario not found");
      await recordAudit(getDb(), { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "forecast.scenario_updated", entityType: "forecast_scenario", entityId: s.id, after: { name, variant: input.variant }, request });
      return s;
    }
    const [s] = await getDb().insert(forecastScenarios).values({ tenantId: ctx.tenantId, name, variant: input.variant, assumptions: input.assumptions, createdByUserId: ctx.userId }).returning();
    await recordAudit(getDb(), { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "forecast.scenario_created", entityType: "forecast_scenario", entityId: s.id, after: { name, variant: input.variant }, request });
    return s;
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code;
    if (code === "23505") throw conflict("A scenario with this name already exists");
    throw e;
  }
}

export async function deleteScenario(ctx: WorkspaceContext, id: string) {
  assertPermission(ctx, "budgets:write");
  const r = await getDb().delete(forecastScenarios).where(and(eq(forecastScenarios.id, id), eq(forecastScenarios.tenantId, ctx.tenantId))).returning({ id: forecastScenarios.id });
  if (!r.length) throw notFound("Scenario not found");
  return { deleted: true };
}

// ------------------------------------------------------------------ F10 / F11

/** Months of runway = liquid cash ÷ monthly burn; N/A when burn ≤ 0. Burn defaults to the average net outflow of the last 3 full months. */
export async function runway(ctx: WorkspaceContext, input: { cash?: string | null; burn?: string | null } = {}) {
  assertPermission(ctx, "reports:read");
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const cash = input.cash ? parseAmountMinor(input.cash, base, "cash") : await liquidCash(ctx, today);
  let burn: bigint;
  let basis: string;
  if (input.burn) {
    burn = parseAmountMinor(input.burn, base, "burn");
    basis = "entered";
  } else {
    const firstOfMonth = `${today.slice(0, 7)}-01`;
    const from = addMonths(firstOfMonth, -3);
    const a = await analytics(ctx, from, addDays(firstOfMonth, -1));
    burn = (a.expenseMinor - a.incomeMinor) / 3n;
    basis = `average of ${from.slice(0, 7)} to ${addDays(firstOfMonth, -1).slice(0, 7)} (expense − income)`;
  }
  return runwayOf(cash, burn, base, basis);
}

export function runwayOf(cash: bigint, burn: bigint, base: string, basis = "entered") {
  return {
    currency: base, cash: dec(cash, base), monthlyBurn: dec(burn, base), basis,
    months: burn <= 0n ? null : (Number((cash * 100n) / burn) / 100).toFixed(2),
  };
}

/** Break-even revenue = fixed costs ÷ contribution margin. Margin must be above 0 and at most 100%. */
export function breakEven(fixed: string, marginPct: string, base: CurrencyCode) {
  const f = parseAmountMinor(fixed, base, "fixedCosts");
  const m = Number(marginPct);
  if (!Number.isFinite(m) || m <= 0 || m > 100) return { valid: false as const, error: "Contribution margin must be above 0% and at most 100%" };
  const rev = BigInt(Math.round((Number(f) * 100) / m));
  return { valid: true as const, currency: base, fixedCosts: dec(f, base), marginPercent: m.toFixed(2), revenue: dec(rev, base) };
}

// ------------------------------------------------------------------ F14 accuracy

export async function takeSnapshot(ctx: WorkspaceContext, input: { endDate: string; scenarioId?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  const f = await buildForecast(ctx, { endDate: input.endDate, scenarioId: input.scenarioId ?? null });
  const [s] = await getDb()
    .insert(forecastSnapshots)
    .values({ tenantId: ctx.tenantId, scenarioId: input.scenarioId ?? null, scenarioName: f.scenario, takenOn: f.today, endDate: f.end, openingMinor: f.openingMinor, projectedInMinor: f.projectedInMinor, projectedOutMinor: f.projectedOutMinor, projectedClosingMinor: f.closingMinor, currency: f.currency, createdByUserId: ctx.userId })
    .returning();
  await recordAudit(getDb(), { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "forecast.snapshot", entityType: "forecast_snapshot", entityId: s.id, after: { endDate: f.end, closing: f.closing }, request });
  return s;
}

/** Each snapshot vs what happened: actual liquid cash on its end date (only once that date has passed). */
export async function forecastAccuracy(ctx: WorkspaceContext) {
  assertPermission(ctx, "reports:read");
  const { timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const snaps = await getDb().select().from(forecastSnapshots).where(eq(forecastSnapshots.tenantId, ctx.tenantId)).orderBy(desc(forecastSnapshots.createdAt)).limit(50);
  const out = [];
  for (const s of snaps) {
    const due = s.endDate <= today;
    const actual = due ? await liquidCash(ctx, s.endDate) : null;
    out.push({
      id: s.id, scenario: s.scenarioName, takenOn: s.takenOn, endDate: s.endDate, currency: s.currency,
      projected: dec(s.projectedClosingMinor, s.currency),
      actual: actual == null ? null : dec(actual, s.currency),
      difference: actual == null ? null : dec(s.projectedClosingMinor - actual, s.currency),
      errorPercent: actual == null || actual === 0n ? null : (Number(((s.projectedClosingMinor - actual) * 10000n) / (actual < 0n ? -actual : actual)) / 100).toFixed(2),
    });
  }
  return out;
}

/** Compare a stored projected figure with an actual one (shared by tests and the UI). */
export const forecastError = (projectedMinor: bigint, actualMinor: bigint) => projectedMinor - actualMinor;

/**
 * F12: expected completion date for a goal under a planned monthly contribution, and again
 * capped by what the last 3 full months actually left over (income − expense). Never changes the goal.
 */
export async function goalFeasibility(ctx: WorkspaceContext, goalId: string, monthly: string) {
  assertPermission(ctx, "reports:read");
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const planned = await goalScenario(ctx, goalId, { monthly });
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  const a = await analytics(ctx, addMonths(firstOfMonth, -3), addDays(firstOfMonth, -1));
  const surplus = (a.incomeMinor - a.expenseMinor) / 3n;
  const plannedMinor = parseAmountMinor(monthly, base, "monthly");
  const capped = surplus < plannedMinor ? surplus : plannedMinor;
  const limited = capped > 0n ? await goalScenario(ctx, goalId, { monthly: dec(capped, base) }) : null;
  return {
    currency: base,
    planned: { monthly: dec(plannedMinor, base), expectedDate: planned.projectedDate },
    cashLimited: { monthly: dec(capped > 0n ? capped : 0n, base), expectedDate: limited?.projectedDate ?? null, averageSurplus: dec(surplus, base) },
    goal: { remaining: planned.live.remaining, dueDate: planned.live.dueDate },
  };
}
