import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { dashboardPrefs } from "../db/schema";
import { validationFailed } from "../errors";
import { bnplDueBetween } from "./bnpl";
import { listBudgets } from "./budgets";
import { weekRange, monthRange } from "./calendar";
import { occurrencesInRange } from "./commitments";
import { listAccounts, workspaceMoneySettings } from "./ledger";
import { dueInstallmentsBetween } from "./loans";
import { analytics, daysInRange, monthsInRange } from "./reports";

/**
 * Main dashboard (M01). Every figure comes from the same rule as Reports
 * (posted/reconciled, live entries, stored base-currency amounts, transfers
 * excluded), for the open workspace only. Income is income-class lines only, so
 * borrowing, owner capital and transfers never count as income; expense is
 * expense-class lines only, so debt principal and transfers never count.
 */

export const PRESETS = ["today", "week", "month", "quarter", "year", "ytd", "all"] as const;
export type Preset = (typeof PRESETS)[number];
export const WIDGETS = ["summary", "cash", "upcoming", "trend", "categories", "budgets"] as const;
export type WidgetId = (typeof WIDGETS)[number];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const invalid = (path: string, message: string) => validationFailed([{ path: [path], message, code: "invalid" }]);
const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const CASH_KINDS = new Set(["bank_current", "bank_savings", "cash_wallet", "digital_wallet"]);

function validDate(d: string, path: string) {
  if (!DATE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) throw invalid(path, "Use a real date (YYYY-MM-DD)");
}

/** Calendar period containing `asOf`. YTD stops at the as-of date; the others are the whole period. */
export function presetRange(preset: Preset, asOf: string, firstEntry: string | null): { from: string; to: string } {
  const y = asOf.slice(0, 4);
  switch (preset) {
    case "today":
      return { from: asOf, to: asOf };
    case "week":
      return weekRange(asOf);
    case "month":
      return monthRange(asOf.slice(0, 7));
    case "quarter": {
      const q = Math.floor((Number(asOf.slice(5, 7)) - 1) / 3);
      const first = String(q * 3 + 1).padStart(2, "0");
      return { from: `${y}-${first}-01`, to: monthRange(`${y}-${String(q * 3 + 3).padStart(2, "0")}`).to };
    }
    case "year":
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case "ytd":
      return { from: `${y}-01-01`, to: asOf };
    case "all": {
      const from = firstEntry && firstEntry < asOf ? firstEntry : asOf;
      // Reports accept twenty years at most.
      return { from: daysInRange(from, asOf) > 7320 ? addDays(asOf, -7319) : from, to: asOf };
    }
  }
}

export interface DashboardQuery {
  preset?: Preset;
  from?: string;
  to?: string;
  asOf?: string;
}

export function resolveRange(q: DashboardQuery, today: string, firstEntry: string | null) {
  const asOf = q.asOf ?? today;
  validDate(asOf, "asOf");
  if (q.from || q.to) {
    if (!q.from || !q.to) throw invalid(q.from ? "to" : "from", "Give both a start and an end date");
    validDate(q.from, "from");
    validDate(q.to, "to");
    if (q.from > q.to) throw invalid("from", "The start date must be on or before the end date");
    if (daysInRange(q.from, q.to) > 7320) throw invalid("from", "Choose twenty years or less");
    return { preset: null, asOf, ...{ from: q.from, to: q.to } };
  }
  const preset = q.preset ?? "month";
  if (!PRESETS.includes(preset)) throw invalid("preset", "Unknown period");
  return { preset, asOf, ...presetRange(preset, asOf, firstEntry) };
}

async function firstEntryDate(ctx: WorkspaceContext) {
  const rows = (await getDb().execute(sql`
    select min(e.entry_date)::text as d from journal_entries e
    where e.tenant_id = ${ctx.tenantId} and e.status = 'posted' and e.finalized_at is not null`)) as unknown as { d: string | null }[];
  return rows[0]?.d ?? null;
}

// ------------------------------------------------------------------ F07 cash

async function cashSummary(ctx: WorkspaceContext, base: string) {
  const accounts = (await listAccounts(ctx)).filter((a) => CASH_KINDS.has(a.kind));
  // Pending = saved drafts not posted yet, on that account, in the account's currency.
  const pending = (await getDb().execute(sql`
    select financial_account_id as id, sum(case when kind = 'income' then amount_minor else -amount_minor end)::text as net
    from capture_drafts d
    where d.tenant_id = ${ctx.tenantId} and d.status = 'draft' and d.amount_minor is not null and d.financial_account_id is not null
      and d.currency = (select f.currency from financial_accounts f where f.id = d.financial_account_id and f.tenant_id = d.tenant_id)
    group by financial_account_id`)) as unknown as { id: string; net: string }[];
  let cleared = 0n;
  let pend = 0n;
  const rows = accounts.map((a) => {
    const c = a.balanceMinor ?? 0n;
    const p = BigInt(pending.find((x) => x.id === a.id)?.net ?? "0");
    const inBase = a.currency === base;
    if (inBase) {
      cleared += c;
      pend += p;
    }
    return { id: a.id, name: a.name, kind: a.kind, currency: a.currency, inTotal: inBase, cleared: dec(c, a.currency), pending: dec(p, a.currency), projected: dec(c + p, a.currency), clearedMinor: c, pendingMinor: p };
  });
  return { currency: base, cleared: dec(cleared, base), pending: dec(pend, base), projected: dec(cleared + pend, base), clearedMinor: cleared, pendingMinor: pend, accounts: rows };
}

// ------------------------------------------------------------------ F08 upcoming

export interface UpcomingItem {
  source: "commitment" | "loan" | "bnpl";
  id: string;
  name: string;
  date: string;
  amount: string;
  currency: string;
  overdue: boolean;
  /** Commitment occurrence key, so settling it can be matched. */
  dueDate?: string;
}

async function upcoming(ctx: WorkspaceContext, today: string, days: number) {
  const to = addDays(today, days);
  const out: UpcomingItem[] = [];
  if (ctx.permissions.has("budgets:read")) {
    const { items } = await occurrencesInRange(ctx, addDays(today, -62), addDays(to, 31));
    for (const o of items) {
      const date = o.movedTo ?? o.dueDate;
      if (o.kind !== "expense" || !["planned", "overdue", "drafted"].includes(o.state) || date > to) continue;
      out.push({ source: "commitment", id: o.commitmentId, name: o.name, date, amount: o.amount, currency: o.currency, overdue: date < today, dueDate: o.dueDate });
    }
  }
  if (ctx.permissions.has("reports:read")) {
    for (const d of await bnplDueBetween(ctx, addDays(today, -62), to)) out.push({ source: "bnpl", id: d.planId, name: `${d.provider}: ${d.merchant} #${d.no}`, date: d.dueDate, amount: d.total, currency: d.currency, overdue: d.dueDate < today });
    for (const d of await dueInstallmentsBetween(ctx, addDays(today, -62), to, { all: true })) {
      if (d.direction !== "borrowed") continue; // money lent is an inflow, not an outflow
      out.push({ source: "loan", id: d.loanId, name: `${d.counterparty} #${d.no}`, date: d.dueDate, amount: d.payment, currency: d.currency, overdue: d.dueDate < today });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

// ------------------------------------------------------------------ F11 budgets

async function budgetTiles(ctx: WorkspaceContext, from: string, to: string, base: string) {
  const months = monthsInRange(from, to).slice(-12);
  const per = new Map<string, { nameAr: string; nameEn: string; months: number; budget: bigint; actual: bigint }>();
  for (const m of months) {
    for (const b of await listBudgets(ctx, m)) {
      const r = per.get(b.categoryId) ?? { nameAr: b.categoryNameAr, nameEn: b.categoryNameEn, months: 0, budget: 0n, actual: 0n };
      r.months++;
      r.budget += b.budgetMinor;
      r.actual += b.spentMinor;
      per.set(b.categoryId, r);
    }
  }
  const avg = (x: bigint, n: number) => (x * 2n + BigInt(n)) / (2n * BigInt(n));
  return [...per.entries()].map(([categoryId, r]) => {
    const budget = avg(r.budget, r.months);
    const actual = avg(r.actual, r.months);
    const diff = actual - budget;
    return {
      categoryId, nameAr: r.nameAr, nameEn: r.nameEn, months: r.months,
      budget: dec(budget, base), actual: dec(actual, base),
      /** Positive = over target (unfavourable). */
      variance: dec(diff < 0n ? -diff : diff, base), over: diff > 0n, varianceMinor: diff,
    };
  });
}

// ------------------------------------------------------------------ F12 prefs

export interface DashboardPrefs {
  order: WidgetId[];
  hidden: WidgetId[];
  mask: boolean;
}

const cleanList = (xs: unknown): WidgetId[] => (Array.isArray(xs) ? [...new Set(xs.filter((x): x is WidgetId => WIDGETS.includes(x as WidgetId)))] : []);

export async function getPrefs(ctx: WorkspaceContext): Promise<DashboardPrefs> {
  const [row] = await getDb().select().from(dashboardPrefs).where(and(eq(dashboardPrefs.tenantId, ctx.tenantId), eq(dashboardPrefs.userId, ctx.userId)));
  const order = cleanList(row?.widgetOrder);
  // Widgets added later go at the end, so nothing silently disappears.
  for (const w of WIDGETS) if (!order.includes(w)) order.push(w);
  return { order, hidden: cleanList(row?.hiddenWidgets), mask: row?.maskAmounts ?? false };
}

export async function savePrefs(ctx: WorkspaceContext, input: Partial<DashboardPrefs>, request?: RequestMeta): Promise<DashboardPrefs> {
  assertPermission(ctx, "reports:read");
  const cur = await getPrefs(ctx);
  const next = {
    order: input.order ? cleanList(input.order) : cur.order,
    hidden: input.hidden ? cleanList(input.hidden) : cur.hidden,
    mask: input.mask ?? cur.mask,
  };
  if (input.order && next.order.length !== input.order.length) throw invalid("order", "Unknown or repeated widget");
  if (input.hidden && next.hidden.length !== input.hidden.length) throw invalid("hidden", "Unknown or repeated widget");
  await getDb().transaction(async (tx) => {
    await tx
      .insert(dashboardPrefs)
      .values({ tenantId: ctx.tenantId, userId: ctx.userId, widgetOrder: next.order, hiddenWidgets: next.hidden, maskAmounts: next.mask })
      .onConflictDoUpdate({ target: [dashboardPrefs.tenantId, dashboardPrefs.userId], set: { widgetOrder: next.order, hiddenWidgets: next.hidden, maskAmounts: next.mask, updatedAt: new Date() } });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "dashboard.prefs_updated", entityType: "dashboard_prefs", entityId: ctx.userId, after: next, request });
  });
  return getPrefs(ctx);
}

// ------------------------------------------------------------------ the dashboard

export async function dashboard(ctx: WorkspaceContext, q: DashboardQuery = {}) {
  assertPermission(ctx, "reports:read");
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const range = resolveRange(q, today, q.preset === "all" ? await firstEntryDate(ctx) : null);
  const a = await analytics(ctx, range.from, range.to);
  // F09: at least six monthly buckets ending with the range's last month, empty months included.
  let trend = a.monthly;
  if (trend.length < 6) {
    const end = range.to.slice(0, 7);
    const [y, m] = end.split("-").map(Number);
    const start = new Date(Date.UTC(y, m - 6, 1)).toISOString().slice(0, 10);
    trend = (await analytics(ctx, start, monthRange(end).to)).monthly;
  }
  const trendOut = trend.map((t) => ({ month: t.month, income: t.income, expense: t.expense, savings: t.savings, incomeMinor: t.incomeMinor, expenseMinor: t.expenseMinor }));
  const [cash, up, budgets, prefs] = await Promise.all([
    cashSummary(ctx, base),
    upcoming(ctx, today, 14),
    ctx.permissions.has("budgets:read") ? budgetTiles(ctx, range.from, range.to, base) : Promise.resolve(null),
    getPrefs(ctx),
  ]);
  return {
    range: { ...range, today, timezone, months: a.months, days: a.days },
    currency: base,
    summary: {
      income: a.income, expense: a.expense, savings: a.surplus,
      incomeMinor: a.incomeMinor, expenseMinor: a.expenseMinor, savingsMinor: a.surplusMinor,
      /** Percent strings; null = N/A (no income). */
      expenseRatio: a.expenseRatio, savingsRate: a.savingsRate,
    },
    cash,
    upcoming: up,
    trend: trendOut,
    categories: a.expenseByCategory.map((c) => ({ categoryId: c.categoryId, nameAr: c.nameAr, nameEn: c.nameEn, total: c.total, share: c.share, monthlyAverage: c.monthlyAverage, count: c.count })),
    incomeCategories: a.incomeByCategory.map((c) => ({ categoryId: c.categoryId, nameAr: c.nameAr, nameEn: c.nameEn, total: c.total, share: c.share, monthlyAverage: c.monthlyAverage, count: c.count })),
    budgets,
    prefs,
  };
}
