import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { monthToDate, nextMonthDate } from "@/lib/budget/status";
import { addDays } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import {
  budgetTemplates, categories, categoryBudgets, categoryTargets, envelopeAllocations, envelopePolicies, envelopeRollovers, periodBudgets,
} from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { listAccounts, parseAmountMinor, workspaceMoneySettings } from "./ledger";
import { monthsInRange } from "./reports";

/**
 * Budget planning (M12). Actuals use the report rule (posted/reconciled, finalized, non-reversal
 * entries, stored base-currency amounts, transfers excluded); a parent category's actual includes
 * its sub-categories.
 *
 *  Monthly target (F01/F02/F15)  snoozed month → 0; else the month's budget (Budgets page) or a dated
 *                                target (seasonal); else the standing monthly target; else none.
 *  Hierarchy (F07)               a parent's effective target = its own target, else the sum of its
 *                                children's; totals add top-level categories only, so nothing is counted twice.
 *  Annual (F03)                  sum of the 12 monthly effective targets (500 × 12 = 6000 with no override).
 *  Variance (F06)                variance = actual − target; % variance = variance ÷ target;
 *                                utilization = actual ÷ target. Shown separately.
 *  Period budgets (F04)          weekly/annual/custom budgets compare spend inside their own dates only.
 *  Averages (F05)                total ÷ number of months in the range, zero months included.
 *  Envelopes (F09-F12)           available = cash in base-currency money accounts; unassigned = available −
 *                                assigned this month. Allocations and moves are planning only (no ledger entry).
 *                                Month close: carry adds unused (allocation − spend, if positive) to next month,
 *                                refill sets next month to the refill amount, reset does nothing. Once per month.
 *  Scenario (F16)                for each month touched: share = covered days ÷ days in that month (28/29 in Feb);
 *                                planned = target × share, rounded half up per month.
 */

const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const roundDiv = (a: bigint, b: bigint) => (b === 0n ? 0n : a >= 0n ? (a * 2n + b) / (2n * b) : -((-a * 2n + b) / (2n * b)));
const pct = (num: bigint, den: bigint) => (den <= 0n ? null : (Number(roundDiv(num * 10000n, den)) / 100).toFixed(2));
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const CASH_KINDS = new Set(["bank_current", "bank_savings", "cash_wallet", "digital_wallet"]);

function checkMonth(m: string, path = "month") {
  if (!MONTH.test(m)) throw invalid(path, "Use YYYY-MM");
}
const daysIn = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

type Cat = { id: string; parentId: string | null; kind: "income" | "expense"; nameAr: string; nameEn: string; systemKey: string | null; archivedAt: Date | null };

async function cats(ctx: WorkspaceContext, db: DbExecutor = getDb()) {
  const rows = (await db
    .select({ id: categories.id, parentId: categories.parentId, kind: categories.kind, nameAr: categories.nameAr, nameEn: categories.nameEn, systemKey: categories.systemKey, archivedAt: categories.archivedAt })
    .from(categories)
    .where(eq(categories.tenantId, ctx.tenantId))) as Cat[];
  return new Map(rows.map((r) => [r.id, r]));
}

async function category(db: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [c] = await db.select().from(categories).where(and(eq(categories.id, id), eq(categories.tenantId, ctx.tenantId)));
  if (!c || c.archivedAt) throw invalid("categoryId", "Category not found in this workspace", "not_found");
  return c;
}

/** Per category and month, income/expense actual (minor, base). Parent roll-up is applied by callers. */
async function actuals(ctx: WorkspaceContext, from: string, to: string, db: DbExecutor = getDb()) {
  const rows = (await db.execute(sql`
    select l.category_id, to_char(e.entry_date, 'YYYY-MM') as month, la.account_class as cls,
      sum(case when l.direction = (case when la.account_class = 'expense' then 'debit' else 'credit' end)::entry_direction then l.functional_amount_minor else -l.functional_amount_minor end)::text as total
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    join ledger_accounts la on la.id = l.ledger_account_id and la.tenant_id = l.tenant_id
    where l.tenant_id = ${ctx.tenantId} and e.status = 'posted' and e.reversal_of_entry_id is null and e.finalized_at is not null
      and t.status in ('posted', 'reconciled') and t.kind <> 'transfer' and la.account_class in ('expense', 'income')
      and l.category_id is not null and e.entry_date >= ${from} and e.entry_date <= ${to}
    group by l.category_id, to_char(e.entry_date, 'YYYY-MM'), la.account_class`)) as unknown as { category_id: string; month: string; cls: string; total: string }[];
  return rows.map((r) => ({ categoryId: r.category_id, month: r.month, minor: BigInt(r.total) }));
}

function rolled(map: Map<string, Cat>, list: { categoryId: string; minor: bigint }[], id: string) {
  let s = 0n;
  for (const a of list) {
    if (a.categoryId === id) s += a.minor;
    else if (map.get(a.categoryId)?.parentId === id) s += a.minor;
  }
  return s;
}

/** Effective monthly target per category (own only, before roll-up). */
async function ownTargets(ctx: WorkspaceContext, months: string[], db: DbExecutor = getDb()) {
  const dates = months.map(monthToDate);
  const [tg, cb] = await Promise.all([
    db.select().from(categoryTargets).where(eq(categoryTargets.tenantId, ctx.tenantId)),
    dates.length ? db.select().from(categoryBudgets).where(and(eq(categoryBudgets.tenantId, ctx.tenantId), inArray(categoryBudgets.month, dates))) : Promise.resolve([]),
  ]);
  const out = new Map<string, Map<string, { minor: bigint; source: "budget" | "month" | "standing" | "snoozed" }>>();
  for (const m of months) {
    const d = monthToDate(m);
    const per = new Map<string, { minor: bigint; source: "budget" | "month" | "standing" | "snoozed" }>();
    for (const s of tg.filter((x) => x.month === null)) per.set(s.categoryId, { minor: s.amountMinor, source: "standing" });
    for (const s of tg.filter((x) => x.month === d && !x.snoozed)) per.set(s.categoryId, { minor: s.amountMinor, source: "month" });
    for (const b of cb.filter((x) => x.month === d)) per.set(b.categoryId, { minor: b.amountMinor, source: "budget" });
    for (const s of tg.filter((x) => x.month === d && x.snoozed)) per.set(s.categoryId, { minor: 0n, source: "snoozed" });
    out.set(m, per);
  }
  return out;
}

/** Own target, else sum of children (F07). */
function effective(map: Map<string, Cat>, own: Map<string, { minor: bigint }>, id: string): bigint | null {
  const o = own.get(id);
  if (o) return o.minor;
  let any = false;
  let s = 0n;
  for (const c of map.values()) {
    if (c.parentId !== id) continue;
    const x = own.get(c.id);
    if (x) {
      any = true;
      s += x.minor;
    }
  }
  return any ? s : null;
}

// ------------------------------------------------------------------ targets

export async function setTarget(
  ctx: WorkspaceContext,
  input: { categoryId: string; month?: string | null; amount?: string | null; snoozed?: boolean },
  request?: RequestMeta,
) {
  assertPermission(ctx, "budgets:write");
  if (input.month) checkMonth(input.month);
  if (input.snoozed && !input.month) throw invalid("month", "Choose the month to snooze");
  await getDb().transaction(async (tx) => {
    await category(tx, ctx, input.categoryId);
    const { base } = await workspaceMoneySettings(ctx, tx);
    const month = input.month ? monthToDate(input.month) : null;
    const where = and(eq(categoryTargets.tenantId, ctx.tenantId), eq(categoryTargets.categoryId, input.categoryId), month ? eq(categoryTargets.month, month) : isNull(categoryTargets.month));
    if (!input.snoozed && (input.amount === null || input.amount === undefined || input.amount === "")) {
      await tx.delete(categoryTargets).where(where);
    } else {
      const amt = input.snoozed ? 0n : parseAmountMinor(input.amount!, base);
      const [ex] = await tx.select({ id: categoryTargets.id }).from(categoryTargets).where(where);
      if (ex) await tx.update(categoryTargets).set({ amountMinor: amt, snoozed: !!input.snoozed, updatedAt: new Date() }).where(eq(categoryTargets.id, ex.id));
      else await tx.insert(categoryTargets).values({ tenantId: ctx.tenantId, categoryId: input.categoryId, month, amountMinor: amt, snoozed: !!input.snoozed });
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "budget_target.set", entityType: "category", entityId: input.categoryId, after: input, request });
  });
}

export async function monthPlan(ctx: WorkspaceContext, month: string) {
  assertPermission(ctx, "budgets:read");
  checkMonth(month);
  const { base } = await workspaceMoneySettings(ctx);
  const [map, own, act] = await Promise.all([cats(ctx), ownTargets(ctx, [month]), actuals(ctx, monthToDate(month), addDays(nextMonthDate(month), -1))]);
  const o = own.get(month)!;
  const row = (c: Cat) => {
    const target = effective(map, o, c.id);
    const actual = rolled(map, act, c.id);
    const v = target === null ? null : actual - target;
    return {
      categoryId: c.id, parentId: c.parentId, kind: c.kind, nameAr: c.nameAr, nameEn: c.nameEn,
      source: o.get(c.id)?.source ?? (target === null ? null : "children"),
      target: target === null ? null : dec(target, base), actual: dec(actual, base),
      variance: v === null ? null : dec(v, base),
      variancePct: v === null || target === null ? null : pct(v, target),
      utilization: target === null ? null : pct(actual, target),
      remaining: target === null ? null : dec(actual < target ? target - actual : 0n, base),
      over: target === null ? null : dec(actual > target ? actual - target : 0n, base),
      targetMinor: target, actualMinor: actual,
    };
  };
  const rows = [...map.values()]
    .filter((c) => !c.archivedAt)
    .map(row)
    .filter((r) => r.targetMinor !== null || r.actualMinor !== 0n);
  const totals = (kind: "income" | "expense") => {
    const top = rows.filter((r) => r.kind === kind && !r.parentId);
    const t = top.reduce((s, r) => s + (r.targetMinor ?? 0n), 0n);
    const a = top.reduce((s, r) => s + r.actualMinor, 0n);
    return { target: dec(t, base), actual: dec(a, base), variance: dec(a - t, base), utilization: pct(a, t), targetMinor: t, actualMinor: a };
  };
  return { month, currency: base, expense: rows.filter((r) => r.kind === "expense"), income: rows.filter((r) => r.kind === "income"), totals: { expense: totals("expense"), income: totals("income") } };
}

export async function annualPlan(ctx: WorkspaceContext, year: number) {
  assertPermission(ctx, "budgets:read");
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw invalid("year", "Choose a year between 2000 and 2100");
  const { base } = await workspaceMoneySettings(ctx);
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const [map, own] = await Promise.all([cats(ctx), ownTargets(ctx, months)]);
  const rows = [...map.values()]
    .filter((c) => !c.archivedAt)
    .map((c) => {
      const per = months.map((m) => effective(map, own.get(m)!, c.id));
      if (per.every((x) => x === null)) return null;
      const total = per.reduce<bigint>((s, x) => s + (x ?? 0n), 0n);
      const overrides = months.filter((m) => ["month", "budget", "snoozed"].includes(own.get(m)!.get(c.id)?.source ?? "")).length;
      return { categoryId: c.id, parentId: c.parentId, kind: c.kind, nameAr: c.nameAr, nameEn: c.nameEn, annual: dec(total, base), monthly: per.map((x) => (x === null ? null : dec(x, base))), overrides, totalMinor: total };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const sum = (k: "income" | "expense") => dec(rows.filter((r) => r.kind === k && !r.parentId).reduce((s, r) => s + r.totalMinor, 0n), base);
  return { year, currency: base, rows, totals: { expense: sum("expense"), income: sum("income") } };
}

// ------------------------------------------------------------------ F05 averages

export async function monthlyAverages(ctx: WorkspaceContext, fromMonth: string, toMonth: string, categoryId?: string | null) {
  assertPermission(ctx, "budgets:read");
  checkMonth(fromMonth, "from");
  checkMonth(toMonth, "to");
  if (fromMonth > toMonth) throw invalid("from", "The start month must be on or before the end month");
  const months = monthsInRange(monthToDate(fromMonth), monthToDate(toMonth));
  if (months.length > 60) throw invalid("from", "Choose 60 months or less");
  const { base } = await workspaceMoneySettings(ctx);
  const [map, act] = await Promise.all([cats(ctx), actuals(ctx, monthToDate(fromMonth), addDays(nextMonthDate(toMonth), -1))]);
  const ids = categoryId ? [categoryId] : [...new Set(act.map((a) => map.get(a.categoryId)?.parentId ?? a.categoryId))];
  if (categoryId && !map.has(categoryId)) throw invalid("categoryId", "Category not found in this workspace", "not_found");
  const rows = ids
    .map((id) => {
      const c = map.get(id)!;
      const perMonth = months.map((m) => rolled(map, act.filter((a) => a.month === m), id));
      const total = perMonth.reduce((s, x) => s + x, 0n);
      return { categoryId: id, kind: c.kind, nameAr: c.nameAr, nameEn: c.nameEn, months: perMonth.map((x, i) => ({ month: months[i], actual: dec(x, base) })), total: dec(total, base), average: dec(roundDiv(total, BigInt(months.length)), base), totalMinor: total };
    })
    .sort((a, b) => (b.totalMinor > a.totalMinor ? 1 : b.totalMinor < a.totalMinor ? -1 : 0));
  return { from: fromMonth, to: toMonth, months: months.length, currency: base, rows };
}

// ------------------------------------------------------------------ F04 period budgets

export async function createPeriodBudget(ctx: WorkspaceContext, input: { categoryId: string; period: "week" | "year" | "custom"; startDate: string; endDate?: string | null; amount: string }, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  const start = input.startDate;
  const end = input.period === "week" ? addDays(start, 6) : input.period === "year" ? addDays(`${Number(start.slice(0, 4)) + 1}${start.slice(4)}`, -1) : input.endDate;
  if (!end || end < start) throw invalid("endDate", "The end date must be on or after the start date");
  return getDb().transaction(async (tx) => {
    const c = await category(tx, ctx, input.categoryId);
    if (c.kind !== "expense") throw invalid("categoryId", "Choose an expense category");
    const { base } = await workspaceMoneySettings(ctx, tx);
    const [r] = await tx.insert(periodBudgets).values({ tenantId: ctx.tenantId, categoryId: c.id, period: input.period, startDate: start, endDate: end, amountMinor: parseAmountMinor(input.amount, base) }).returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "period_budget.created", entityType: "period_budget", entityId: r.id, after: { ...input, endDate: end }, request });
    return r.id;
  });
}

export async function deletePeriodBudget(ctx: WorkspaceContext, id: string) {
  assertPermission(ctx, "budgets:write");
  const r = await getDb().delete(periodBudgets).where(and(eq(periodBudgets.id, id), eq(periodBudgets.tenantId, ctx.tenantId))).returning({ id: periodBudgets.id });
  if (!r.length) throw notFound("Budget not found");
}

export async function listPeriodBudgets(ctx: WorkspaceContext) {
  assertPermission(ctx, "budgets:read");
  const { base } = await workspaceMoneySettings(ctx);
  const [rows, map] = await Promise.all([getDb().select().from(periodBudgets).where(eq(periodBudgets.tenantId, ctx.tenantId)).orderBy(asc(periodBudgets.startDate)), cats(ctx)]);
  const out = [];
  for (const r of rows) {
    const act = await actuals(ctx, r.startDate, r.endDate);
    const spent = rolled(map, act, r.categoryId);
    const c = map.get(r.categoryId)!;
    out.push({
      id: r.id, period: r.period as "week" | "year" | "custom", startDate: r.startDate, endDate: r.endDate, categoryId: r.categoryId, nameAr: c.nameAr, nameEn: c.nameEn,
      budget: dec(r.amountMinor, base), spent: dec(spent, base), utilization: pct(spent, r.amountMinor),
      remaining: dec(spent < r.amountMinor ? r.amountMinor - spent : 0n, base), over: dec(spent > r.amountMinor ? spent - r.amountMinor : 0n, base),
    });
  }
  return out;
}

// ------------------------------------------------------------------ F09-F12 envelopes

async function cashAvailable(ctx: WorkspaceContext, base: string) {
  return (await listAccounts(ctx)).filter((a) => CASH_KINDS.has(a.kind) && a.currency === base).reduce((s, a) => s + (a.balanceMinor ?? 0n), 0n);
}

async function allocationsOf(db: DbExecutor, ctx: WorkspaceContext, month: string) {
  const rows = await db.select().from(envelopeAllocations).where(and(eq(envelopeAllocations.tenantId, ctx.tenantId), eq(envelopeAllocations.month, monthToDate(month))));
  return new Map(rows.map((r) => [r.categoryId, r.amountMinor]));
}

export async function envelopes(ctx: WorkspaceContext, month: string) {
  assertPermission(ctx, "budgets:read");
  checkMonth(month);
  const { base } = await workspaceMoneySettings(ctx);
  const [map, alloc, own, act, available, policies] = await Promise.all([
    cats(ctx), allocationsOf(getDb(), ctx, month), ownTargets(ctx, [month]),
    actuals(ctx, monthToDate(month), addDays(nextMonthDate(month), -1)), cashAvailable(ctx, base),
    getDb().select().from(envelopePolicies).where(eq(envelopePolicies.tenantId, ctx.tenantId)),
  ]);
  const o = own.get(month)!;
  const assigned = [...alloc.values()].reduce((s, x) => s + x, 0n);
  const ids = new Set([...alloc.keys(), ...[...o.keys()].filter((id) => map.get(id)?.kind === "expense")]);
  const rows = [...ids].map((id) => {
    const c = map.get(id)!;
    const a = alloc.get(id) ?? 0n;
    const spent = rolled(map, act, id);
    const p = policies.find((x) => x.categoryId === id);
    return { categoryId: id, nameAr: c.nameAr, nameEn: c.nameEn, allocated: dec(a, base), target: o.get(id) ? dec(o.get(id)!.minor, base) : null, spent: dec(spent, base), left: dec(a - spent, base), allocatedMinor: a, targetMinor: o.get(id)?.minor ?? null, policy: (p?.policy ?? "reset") as "reset" | "carry" | "refill", refill: p?.refillMinor ? dec(p.refillMinor, base) : null };
  });
  return { month, currency: base, available: dec(available, base), assigned: dec(assigned, base), unassigned: dec(available - assigned, base), availableMinor: available, assignedMinor: assigned, rows };
}

async function lockMonth(tx: DbExecutor, ctx: WorkspaceContext) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`envelopes:${ctx.tenantId}`}))`);
}

async function setAllocation(tx: DbExecutor, ctx: WorkspaceContext, month: string, categoryId: string, amount: bigint) {
  await tx
    .insert(envelopeAllocations)
    .values({ tenantId: ctx.tenantId, month: monthToDate(month), categoryId, amountMinor: amount })
    .onConflictDoUpdate({ target: [envelopeAllocations.tenantId, envelopeAllocations.month, envelopeAllocations.categoryId], set: { amountMinor: amount, updatedAt: new Date() } });
}

/**
 * Assign an envelope amount. The month's total may not exceed available cash. Changes from several members are
 * serialised by a per-workspace lock (M24-F12): mode "add" adds to the current amount, so two members adding at
 * once both count; mode "set" with `expected` (the amount the member saw) refuses with 409 when someone else
 * changed it meanwhile, instead of silently overwriting. Every change is recorded with who, before and after.
 */
export async function allocate(ctx: WorkspaceContext, input: { month: string; categoryId: string; amount: string; mode?: "set" | "add" | null; expected?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  checkMonth(input.month);
  const { base } = await workspaceMoneySettings(ctx);
  const available = await cashAvailable(ctx, base);
  await getDb().transaction(async (tx) => {
    await lockMonth(tx, ctx);
    const c = await category(tx, ctx, input.categoryId);
    if (c.kind !== "expense") throw invalid("categoryId", "Choose an expense category");
    const zero = (v: string) => /^0+([.,]0+)?$/.test(v.trim());
    const given = zero(input.amount) ? 0n : parseAmountMinor(input.amount, base);
    const alloc = await allocationsOf(tx, ctx, input.month);
    const current = alloc.get(input.categoryId) ?? 0n;
    if (input.mode !== "add" && input.expected !== undefined && input.expected !== null) {
      const exp = zero(input.expected) ? 0n : parseAmountMinor(input.expected, base, "expected");
      if (exp !== current) throw conflict(`This envelope was changed by someone else: it is now ${dec(current, base)}. Review and try again.`);
    }
    const amt = input.mode === "add" ? current + given : given;
    const others = [...alloc.entries()].filter(([k]) => k !== input.categoryId).reduce((s, [, v]) => s + v, 0n);
    if (others + amt > available) throw invalid("amount", `Only ${dec(available - others, base)} is unassigned`, "over_available");
    await setAllocation(tx, ctx, input.month, input.categoryId, amt);
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "envelope.allocated", entityType: "category", entityId: input.categoryId, before: { month: input.month, amount: dec(current, base) }, after: { month: input.month, amount: dec(amt, base), mode: input.mode ?? "set" }, request });
  });
  return envelopes(ctx, input.month);
}

/** F11: move capacity between envelopes. No ledger entry; cash is unchanged. */
export async function moveAllocation(ctx: WorkspaceContext, input: { month: string; fromCategoryId: string; toCategoryId: string; amount: string }, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  checkMonth(input.month);
  if (input.fromCategoryId === input.toCategoryId) throw invalid("toCategoryId", "Choose two different envelopes");
  const { base } = await workspaceMoneySettings(ctx);
  await getDb().transaction(async (tx) => {
    await lockMonth(tx, ctx);
    const to = await category(tx, ctx, input.toCategoryId);
    if (to.kind !== "expense") throw invalid("toCategoryId", "Choose an expense category");
    const amt = parseAmountMinor(input.amount, base);
    const alloc = await allocationsOf(tx, ctx, input.month);
    const from = alloc.get(input.fromCategoryId) ?? 0n;
    if (amt > from) throw invalid("amount", `Only ${dec(from, base)} is in that envelope`, "too_large");
    await setAllocation(tx, ctx, input.month, input.fromCategoryId, from - amt);
    await setAllocation(tx, ctx, input.month, input.toCategoryId, (alloc.get(input.toCategoryId) ?? 0n) + amt);
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "envelope.moved", entityType: "workspace", entityId: ctx.tenantId, after: { ...input, amount: dec(amt, base) }, request });
  });
  return envelopes(ctx, input.month);
}

/** F10: what each envelope still needs to reach its target, filled in order until unassigned cash runs out. */
export async function suggestAllocation(ctx: WorkspaceContext, month: string) {
  const e = await envelopes(ctx, month);
  const { base } = await workspaceMoneySettings(ctx);
  let left = e.availableMinor - e.assignedMinor;
  const items: { categoryId: string; nameAr: string; nameEn: string; add: string; addMinor: bigint }[] = [];
  for (const r of e.rows) {
    if (r.targetMinor === null || left <= 0n) continue;
    const need = r.targetMinor - r.allocatedMinor;
    if (need <= 0n) continue;
    const add = need < left ? need : left;
    left -= add;
    items.push({ categoryId: r.categoryId, nameAr: r.nameAr, nameEn: r.nameEn, add: dec(add, base), addMinor: add });
  }
  return { month, currency: base, items, total: dec(items.reduce((s, x) => s + x.addMinor, 0n), base), unassignedAfter: dec(left, base) };
}

/** Applies the suggestion after confirmation. Running it again finds nothing left to add. */
export async function applyAllocation(ctx: WorkspaceContext, month: string, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  checkMonth(month);
  const { base } = await workspaceMoneySettings(ctx);
  const available = await cashAvailable(ctx, base);
  const applied: { categoryId: string; add: string }[] = [];
  await getDb().transaction(async (tx) => {
    await lockMonth(tx, ctx);
    const [alloc, own] = await Promise.all([allocationsOf(tx, ctx, month), ownTargets(ctx, [month], tx)]);
    const map = await cats(ctx, tx);
    let left = available - [...alloc.values()].reduce((s, x) => s + x, 0n);
    for (const [id, t] of own.get(month)!) {
      if (left <= 0n || map.get(id)?.kind !== "expense") continue;
      const need = t.minor - (alloc.get(id) ?? 0n);
      if (need <= 0n) continue;
      const add = need < left ? need : left;
      left -= add;
      await setAllocation(tx, ctx, month, id, (alloc.get(id) ?? 0n) + add);
      applied.push({ categoryId: id, add: dec(add, base) });
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "envelope.auto_allocated", entityType: "workspace", entityId: ctx.tenantId, after: { month, applied }, request });
  });
  return { applied, envelopes: await envelopes(ctx, month) };
}

export async function setEnvelopePolicy(ctx: WorkspaceContext, input: { categoryId: string; policy: "reset" | "carry" | "refill"; refill?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  const { base } = await workspaceMoneySettings(ctx);
  await getDb().transaction(async (tx) => {
    await category(tx, ctx, input.categoryId);
    const refill = input.policy === "refill" ? parseAmountMinor(input.refill ?? "", base, "refill") : null;
    await tx
      .insert(envelopePolicies)
      .values({ tenantId: ctx.tenantId, categoryId: input.categoryId, policy: input.policy, refillMinor: refill })
      .onConflictDoUpdate({ target: [envelopePolicies.tenantId, envelopePolicies.categoryId], set: { policy: input.policy, refillMinor: refill } });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "envelope.policy_set", entityType: "category", entityId: input.categoryId, after: input, request });
  });
}

/** F12: closes a month for the envelopes, once per category. */
export async function rollover(ctx: WorkspaceContext, fromMonth: string, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  checkMonth(fromMonth);
  const { base } = await workspaceMoneySettings(ctx);
  const next = nextMonthDate(fromMonth).slice(0, 7);
  const done: { categoryId: string; policy: string; amount: string }[] = [];
  await getDb().transaction(async (tx) => {
    await lockMonth(tx, ctx);
    const [map, alloc, nextAlloc, policies, act, prior] = await Promise.all([
      cats(ctx, tx), allocationsOf(tx, ctx, fromMonth), allocationsOf(tx, ctx, next),
      tx.select().from(envelopePolicies).where(eq(envelopePolicies.tenantId, ctx.tenantId)),
      actuals(ctx, monthToDate(fromMonth), addDays(nextMonthDate(fromMonth), -1), tx),
      tx.select().from(envelopeRollovers).where(and(eq(envelopeRollovers.tenantId, ctx.tenantId), eq(envelopeRollovers.fromMonth, monthToDate(fromMonth)))),
    ]);
    for (const p of policies) {
      if (p.policy === "reset" || prior.some((x) => x.categoryId === p.categoryId)) continue;
      let amount = 0n;
      if (p.policy === "carry") {
        const unused = (alloc.get(p.categoryId) ?? 0n) - rolled(map, act, p.categoryId);
        if (unused <= 0n) continue;
        amount = unused;
        await setAllocation(tx, ctx, next, p.categoryId, (nextAlloc.get(p.categoryId) ?? 0n) + unused);
      } else {
        amount = p.refillMinor!;
        await setAllocation(tx, ctx, next, p.categoryId, p.refillMinor!);
      }
      await tx.insert(envelopeRollovers).values({ tenantId: ctx.tenantId, fromMonth: monthToDate(fromMonth), categoryId: p.categoryId, policy: p.policy, amountMinor: amount });
      done.push({ categoryId: p.categoryId, policy: p.policy, amount: dec(amount, base) });
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "envelope.rollover", entityType: "workspace", entityId: ctx.tenantId, after: { fromMonth, done }, request });
  });
  return { fromMonth, toMonth: next, done };
}

// ------------------------------------------------------------------ F14 templates and cloning

export async function saveTemplate(ctx: WorkspaceContext, input: { name: string; month: string }, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  checkMonth(input.month);
  const name = input.name.trim();
  if (!name) throw invalid("name", "Enter a name", "required");
  const { base } = await workspaceMoneySettings(ctx);
  const [map, own] = await Promise.all([cats(ctx), ownTargets(ctx, [input.month])]);
  const items = [...own.get(input.month)!.entries()]
    .filter(([, v]) => v.source !== "snoozed")
    .map(([id, v]) => {
      const c = map.get(id)!;
      return { categoryId: id, nameAr: c.nameAr, nameEn: c.nameEn, systemKey: c.systemKey, kind: c.kind, amountMinor: v.minor.toString() };
    });
  if (!items.length) throw conflict("That month has no targets to save");
  return getDb().transaction(async (tx) => {
    const [t] = await tx.insert(budgetTemplates).values({ tenantId: ctx.tenantId, name: name.slice(0, 80), items, currency: base }).returning({ id: budgetTemplates.id });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "budget_template.saved", entityType: "budget_template", entityId: t.id, after: { name, month: input.month, items: items.length }, request });
    return t.id;
  });
}

export async function listTemplates(ctx: WorkspaceContext) {
  assertPermission(ctx, "budgets:read");
  const rows = await getDb().select().from(budgetTemplates).where(eq(budgetTemplates.tenantId, ctx.tenantId)).orderBy(asc(budgetTemplates.name));
  return rows.map((r) => ({ id: r.id, name: r.name, currency: r.currency, count: r.items.length, items: r.items.map((i) => ({ ...i, amount: dec(BigInt(i.amountMinor), r.currency) })) }));
}

/**
 * Preview (apply = false) or apply a template to a month of a workspace — this one or another the
 * caller can budget in. Categories match by id, then system key, then name. Only targets are
 * written; no transaction is copied.
 */
export async function applyTemplate(src: WorkspaceContext, templateId: string, dst: WorkspaceContext, month: string, apply: boolean, request?: RequestMeta) {
  assertPermission(src, "budgets:read");
  assertPermission(dst, apply ? "budgets:write" : "budgets:read");
  checkMonth(month);
  const [t] = await getDb().select().from(budgetTemplates).where(and(eq(budgetTemplates.id, templateId), eq(budgetTemplates.tenantId, src.tenantId)));
  if (!t) throw notFound("Template not found");
  const { base } = await workspaceMoneySettings(dst);
  if (base !== t.currency) throw conflict(`This template is in ${t.currency}; the workspace uses ${base}`);
  const map = await cats(dst);
  const list = [...map.values()].filter((c) => !c.archivedAt);
  const matched = t.items.map((i) => {
    const c = list.find((x) => x.id === i.categoryId) ?? (i.systemKey ? list.find((x) => x.systemKey === i.systemKey && x.kind === i.kind) : undefined) ?? list.find((x) => x.kind === i.kind && (x.nameAr === i.nameAr || x.nameEn === i.nameEn));
    return { item: i, category: c ?? null };
  });
  if (apply) {
    await getDb().transaction(async (tx) => {
      for (const m of matched) {
        if (!m.category) continue;
        const where = and(eq(categoryTargets.tenantId, dst.tenantId), eq(categoryTargets.categoryId, m.category.id), eq(categoryTargets.month, monthToDate(month)));
        const [ex] = await tx.select({ id: categoryTargets.id }).from(categoryTargets).where(where);
        if (ex) await tx.update(categoryTargets).set({ amountMinor: BigInt(m.item.amountMinor), snoozed: false, updatedAt: new Date() }).where(eq(categoryTargets.id, ex.id));
        else await tx.insert(categoryTargets).values({ tenantId: dst.tenantId, categoryId: m.category.id, month: monthToDate(month), amountMinor: BigInt(m.item.amountMinor) });
      }
      await recordAudit(tx, { tenantId: dst.tenantId, actorUserId: dst.userId, action: "budget_template.applied", entityType: "budget_template", entityId: templateId, after: { month, sourceWorkspace: src.tenantId }, request });
    });
  }
  return {
    applied: apply, month,
    items: matched.map((m) => ({ nameAr: m.item.nameAr, nameEn: m.item.nameEn, amount: dec(BigInt(m.item.amountMinor), t.currency), categoryId: m.category?.id ?? null, matched: !!m.category })),
  };
}

// ------------------------------------------------------------------ F16 scenario

export async function savingsScenario(ctx: WorkspaceContext, input: { from: string; to: string; savingsTarget: string }) {
  assertPermission(ctx, "budgets:read");
  const D = /^\d{4}-\d{2}-\d{2}$/;
  if (!D.test(input.from) || !D.test(input.to) || input.from > input.to) throw invalid("from", "Choose a valid period");
  const { base } = await workspaceMoneySettings(ctx);
  const goal = parseAmountMinor(input.savingsTarget, base, "savingsTarget");
  const months = monthsInRange(input.from, input.to);
  if (months.length > 36) throw invalid("from", "Choose 36 months or less");
  const [map, own] = await Promise.all([cats(ctx), ownTargets(ctx, months)]);
  const tops = [...map.values()].filter((c) => !c.parentId && !c.archivedAt);
  let inc = 0n;
  let exp = 0n;
  let want = 0n;
  const rows = months.map((m) => {
    const first = monthToDate(m);
    const last = addDays(nextMonthDate(m), -1);
    const s = input.from > first ? input.from : first;
    const e = input.to < last ? input.to : last;
    const covered = BigInt(Math.round((Date.parse(`${e}T00:00:00Z`) - Date.parse(`${s}T00:00:00Z`)) / 86_400_000) + 1);
    const days = BigInt(daysIn(m));
    const o = own.get(m)!;
    const sum = (k: "income" | "expense") => tops.filter((c) => c.kind === k).reduce((acc, c) => acc + (effective(map, o, c.id) ?? 0n), 0n);
    const i = roundDiv(sum("income") * covered, days);
    const x = roundDiv(sum("expense") * covered, days);
    const g = roundDiv(goal * covered, days);
    inc += i;
    exp += x;
    want += g;
    return { month: m, days: Number(days), coveredDays: Number(covered), share: `${covered}/${days}`, income: dec(i, base), expense: dec(x, base), savings: dec(i - x, base), savingsTarget: dec(g, base) };
  });
  return {
    from: input.from, to: input.to, currency: base, rule: "target × covered days ÷ days in that month, rounded half up per month",
    rows, income: dec(inc, base), expense: dec(exp, base), plannedSavings: dec(inc - exp, base), savingsTarget: dec(want, base),
    gap: dec(inc - exp - want, base), meets: inc - exp >= want,
  };
}

/** M24-F12: who changed which envelope this month, with before/after amounts (newest first). */
export async function envelopeHistory(ctx: WorkspaceContext, month: string, limit = 30) {
  assertPermission(ctx, "budgets:read");
  checkMonth(month);
  const rows = (await getDb().execute(sql`
    select a.action, a.entity_id, a.before, a.after, a.occurred_at, u.name as actor
    from audit_events a left join users u on u.id = a.actor_user_id
    where a.tenant_id = ${ctx.tenantId} and a.action in ('envelope.allocated', 'envelope.moved') and a.after->>'month' = ${month}
    order by a.id desc limit ${Math.max(1, Math.min(100, limit))}`)) as unknown as { action: string; entity_id: string | null; before: { amount?: string } | null; after: { amount?: string; mode?: string; fromCategoryId?: string; toCategoryId?: string; categoryId?: string } | null; occurred_at: Date | string; actor: string | null }[];
  const cats = new Map((await getDb().select({ id: categories.id, nameAr: categories.nameAr, nameEn: categories.nameEn }).from(categories).where(eq(categories.tenantId, ctx.tenantId))).map((c) => [c.id, c]));
  const name = (id?: string | null) => (id ? cats.get(id) ?? null : null);
  return rows.map((r) => ({
    action: r.action === "envelope.moved" ? ("moved" as const) : ("allocated" as const),
    actor: r.actor,
    at: new Date(r.occurred_at).toISOString(),
    category: r.action === "envelope.moved" ? null : name(r.entity_id),
    from: r.action === "envelope.moved" ? name(r.after?.fromCategoryId) : null,
    to: r.action === "envelope.moved" ? name(r.after?.toCategoryId) : null,
    before: r.before?.amount ?? null,
    after: r.after?.amount ?? null,
    mode: r.after?.mode ?? null,
  }));
}
