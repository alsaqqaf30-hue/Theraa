import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { financialAccounts, goalAllocations, goalChallenges, goals } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { listAccounts, parseAmountMinor, periodSummary, workspaceMoneySettings } from "./ledger";
import { createTransfer } from "./ledger-ops";
import { notifyOnce } from "./notifications";

/**
 * Savings goals (M18-F01..F10). Goals are earmarks: allocations never post to
 * the ledger, so saving is never counted as spending. Moving real money to a
 * savings account is a normal transfer (also not an expense).
 */

type Goal = typeof goals.$inferSelect;
const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);

/** Whole months left until `due` (at least 1): 2026-12-06 → 2027-06-06 = 6. */
export function monthsLeft(today: string, due: string) {
  const [ty, tm, td] = today.split("-").map(Number);
  const [dy, dm, dd] = due.split("-").map(Number);
  const m = (dy - ty) * 12 + (dm - tm) + (dd >= td ? 0 : -1);
  return Math.max(1, m);
}
const ceilDiv = (a: bigint, b: bigint) => (a <= 0n ? 0n : (a + b - 1n) / b);

export interface GoalView {
  id: string;
  kind: "target" | "emergency";
  name: string;
  currency: string;
  target: string;
  targetMinor: bigint;
  savedMinor: bigint;
  saved: string;
  remainingMinor: bigint;
  remaining: string;
  percent: number;
  dueDate: string | null;
  priority: number;
  monthsLeft: number | null;
  /** Needed per month / week to reach the target by the due date, with no assumed return (M18-F06). */
  requiredMonthly: string | null;
  requiredWeekly: string | null;
  linkedAccountId: string | null;
  emergencyMonths: number | null;
  essentialMonthly: string | null;
  status: "active" | "completed" | "archived";
  completedAt: string | null;
  /** Configured milestone percentages and which of them are reached (M18-F09). */
  milestones: number[];
  reachedMilestones: number[];
}

export function computeGoal(g: Pick<Goal, "targetMinor" | "currency" | "dueDate">, savedMinor: bigint, today: string) {
  const remainingMinor = g.targetMinor > savedMinor ? g.targetMinor - savedMinor : 0n;
  const percent = Number((savedMinor * 100n) / g.targetMinor);
  const months = g.dueDate ? monthsLeft(today, g.dueDate) : null;
  const weeks = g.dueDate ? Math.max(1, Math.ceil((Date.parse(g.dueDate) - Date.parse(today)) / (7 * 86_400_000))) : null;
  return {
    remainingMinor,
    percent: Math.max(0, percent),
    monthsLeft: months,
    requiredMonthly: months ? dec(ceilDiv(remainingMinor, BigInt(months)), g.currency) : null,
    requiredWeekly: weeks ? dec(ceilDiv(remainingMinor, BigInt(weeks)), g.currency) : null,
  };
}

function toView(g: Goal, savedMinor: bigint, today: string): GoalView {
  const c = computeGoal(g, savedMinor, today);
  return {
    id: g.id,
    kind: g.kind,
    name: g.name,
    currency: g.currency,
    target: dec(g.targetMinor, g.currency),
    targetMinor: g.targetMinor,
    savedMinor,
    saved: dec(savedMinor, g.currency),
    remainingMinor: c.remainingMinor,
    remaining: dec(c.remainingMinor, g.currency),
    percent: c.percent,
    dueDate: g.dueDate,
    priority: g.priority,
    monthsLeft: c.monthsLeft,
    requiredMonthly: c.requiredMonthly,
    requiredWeekly: c.requiredWeekly,
    linkedAccountId: g.linkedAccountId,
    emergencyMonths: g.emergencyMonths,
    essentialMonthly: g.essentialMonthlyMinor !== null ? dec(g.essentialMonthlyMinor, g.currency) : null,
    status: g.status,
    completedAt: g.completedAt?.toISOString() ?? null,
    milestones: [...g.milestones].sort((a, b) => a - b),
    reachedMilestones: [...g.milestones].filter((m) => savedMinor * 100n >= g.targetMinor * BigInt(m)).sort((a, b) => a - b),
  };
}

/** 1..99, unique, at most 5 (100 = completion is always on). */
export function cleanMilestones(list: number[] | null | undefined) {
  const out = [...new Set((list ?? []).map(Number))].filter((m) => Number.isInteger(m) && m >= 1 && m <= 99).sort((a, b) => a - b);
  if (out.length > 5) throw invalid("milestones", "At most 5 milestones", "too_many");
  return out;
}

async function savedByGoal(db: DbExecutor, ctx: WorkspaceContext, ids: string[]) {
  if (!ids.length) return new Map<string, bigint>();
  const rows = await db
    .select({ id: goalAllocations.goalId, total: sql<string>`sum(${goalAllocations.amountMinor})::text` })
    .from(goalAllocations)
    .where(and(eq(goalAllocations.tenantId, ctx.tenantId), inArray(goalAllocations.goalId, ids)))
    .groupBy(goalAllocations.goalId);
  return new Map(rows.map((r) => [r.id, BigInt(r.total)]));
}

async function today(ctx: WorkspaceContext, db: DbExecutor = getDb()) {
  return todayIn((await workspaceMoneySettings(ctx, db)).timezone);
}

export interface GoalInput {
  kind: "target" | "emergency";
  name: string;
  currency: string;
  amount?: string | null;
  dueDate?: string | null;
  priority?: number;
  emergencyMonths?: number | null;
  essentialMonthly?: string | null;
  linkedAccountId?: string | null;
  milestones?: number[] | null;
}

/** Average monthly spending over the last 3 full months (base currency): a suggestion for the emergency fund (M18-F02). */
export async function essentialSuggestion(ctx: WorkspaceContext) {
  assertPermission(ctx, "reports:read");
  const t = await today(ctx);
  const firstThisMonth = `${t.slice(0, 7)}-01`;
  const to = addDays(firstThisMonth, -1);
  const [y, m] = firstThisMonth.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 4, 1)).toISOString().slice(0, 10);
  const s = await periodSummary(ctx, from, to);
  const avg = s.expenseMinor / 3n;
  return { from, to, currency: s.currency, monthlyAverage: dec(avg, s.currency), monthlyAverageMinor: avg };
}

export async function createGoal(ctx: WorkspaceContext, input: GoalInput, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  const currency = input.currency.toUpperCase();
  if (!isCurrencyCode(currency)) throw invalid("currency", "Unsupported currency", "invalid_currency");
  let targetMinor: bigint;
  let essential: bigint | null = null;
  if (input.kind === "emergency") {
    if (!input.emergencyMonths || !input.essentialMonthly) throw invalid("emergencyMonths", "Enter months and essential monthly spending", "missing");
    essential = parseAmountMinor(input.essentialMonthly, currency, "essentialMonthly");
    targetMinor = essential * BigInt(input.emergencyMonths);
  } else {
    if (!input.amount) throw invalid("amount", "Enter the target amount", "missing");
    targetMinor = parseAmountMinor(input.amount, currency, "amount");
  }
  const db = getDb();
  return db.transaction(async (tx) => {
    if (input.linkedAccountId) {
      const [a] = await tx.select({ id: financialAccounts.id }).from(financialAccounts).where(and(eq(financialAccounts.id, input.linkedAccountId), eq(financialAccounts.tenantId, ctx.tenantId)));
      if (!a) throw invalid("linkedAccountId", "Account not found in this workspace", "not_found");
    }
    const [g] = await tx
      .insert(goals)
      .values({
        tenantId: ctx.tenantId,
        kind: input.kind,
        name: input.name.trim(),
        targetMinor,
        currency,
        dueDate: input.dueDate || null,
        priority: input.priority ?? 2,
        emergencyMonths: input.kind === "emergency" ? input.emergencyMonths! : null,
        essentialMonthlyMinor: essential,
        linkedAccountId: input.linkedAccountId || null,
        milestones: cleanMilestones(input.milestones),
        createdByUserId: ctx.userId,
      })
      .returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "goal.created", entityType: "goal", entityId: g.id, after: { name: g.name, target: dec(targetMinor, currency), currency }, request });
    return toView(g, 0n, await today(ctx, tx));
  });
}

export async function listGoals(ctx: WorkspaceContext, opts: { includeArchived?: boolean } = {}) {
  assertPermission(ctx, "budgets:read");
  const db = getDb();
  const rows = await db.select().from(goals).where(eq(goals.tenantId, ctx.tenantId)).orderBy(asc(goals.priority), asc(goals.dueDate), asc(goals.createdAt));
  const visible = rows.filter((g) => opts.includeArchived || g.status !== "archived");
  const saved = await savedByGoal(db, ctx, visible.map((g) => g.id));
  const t = await today(ctx, db);
  const items = visible.map((g) => toView(g, saved.get(g.id) ?? 0n, t));
  return { items, warnings: await overAllocation(ctx, rows, saved) };
}

/** M18-F07: goals linked to the same account must not claim more than its balance. Warn, do not block. */
async function overAllocation(ctx: WorkspaceContext, rows: Goal[], saved: Map<string, bigint>) {
  const linked = rows.filter((g) => g.linkedAccountId && g.status !== "archived");
  if (!linked.length || !ctx.permissions.has("reports:read") || !ctx.permissions.has("accounts:read")) return [];
  const accounts = await listAccounts(ctx);
  const out: { accountId: string; accountName: string; currency: string; claimed: string; balance: string; over: string }[] = [];
  for (const a of accounts) {
    const mine = linked.filter((g) => g.linkedAccountId === a.id && g.currency === a.currency);
    if (!mine.length || a.balanceMinor === null) continue;
    const claimed = mine.reduce((s, g) => s + (saved.get(g.id) ?? 0n), 0n);
    if (claimed > a.balanceMinor) out.push({ accountId: a.id, accountName: a.name, currency: a.currency, claimed: dec(claimed, a.currency), balance: dec(a.balanceMinor, a.currency), over: dec(claimed - a.balanceMinor, a.currency) });
  }
  return out;
}

async function lockGoal(tx: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [g] = await tx.select().from(goals).where(and(eq(goals.id, id), eq(goals.tenantId, ctx.tenantId))).for("update");
  if (!g) throw notFound("Goal not found");
  return g;
}

export interface ContributionInput {
  amount: string;
  date: string;
  note?: string | null;
  /** Also move the money with a real transfer from this account to the goal's linked account. */
  fromAccountId?: string | null;
}

/** M18-F03: contribution (+). With fromAccountId, a real transfer is posted too: never an expense. */
export async function contribute(ctx: WorkspaceContext, id: string, input: ContributionInput, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  let transferId: string | null = null;
  const db = getDb();
  const [pre] = await db.select().from(goals).where(and(eq(goals.id, id), eq(goals.tenantId, ctx.tenantId)));
  if (!pre) throw notFound("Goal not found");
  if (pre.status === "archived") throw conflict("Archived goal");
  const amountMinor = parseAmountMinor(input.amount, pre.currency as CurrencyCode, "amount");
  if (input.fromAccountId) {
    if (!pre.linkedAccountId) throw invalid("fromAccountId", "Link a savings account to the goal first", "no_linked_account");
    const t = await createTransfer(ctx, { fromAccountId: input.fromAccountId, toAccountId: pre.linkedAccountId, amount: input.amount, date: input.date, description: `ادخار: ${pre.name}`, eventKey: `goal:${id}:${Date.now()}:${Math.random().toString(36).slice(2)}` }, request);
    transferId = t.transactionId;
  }
  return allocate(ctx, id, amountMinor, input.date, input.note ?? null, transferId, request);
}

/** M18-F04: withdrawal / reallocation (−). Cannot take out more than is set aside. */
export async function withdraw(ctx: WorkspaceContext, id: string, input: { amount: string; date: string; note?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  const [g] = await getDb().select().from(goals).where(and(eq(goals.id, id), eq(goals.tenantId, ctx.tenantId)));
  if (!g) throw notFound("Goal not found");
  return allocate(ctx, id, -parseAmountMinor(input.amount, g.currency as CurrencyCode, "amount"), input.date, input.note ?? null, null, request);
}

async function allocate(ctx: WorkspaceContext, id: string, amountMinor: bigint, date: string, note: string | null, transferId: string | null, request?: RequestMeta) {
  const result = await getDb().transaction(async (tx) => {
    const g = await lockGoal(tx, ctx, id);
    const before = (await savedByGoal(tx, ctx, [id])).get(id) ?? 0n;
    const after = before + amountMinor;
    if (after < 0n) throw invalid("amount", `Only ${dec(before, g.currency)} is set aside for this goal`, "exceeds_saved");
    await tx.insert(goalAllocations).values({ tenantId: ctx.tenantId, goalId: id, amountMinor, allocatedOn: date, note: note?.trim().slice(0, 200) || null, transferTransactionId: transferId, createdByUserId: ctx.userId });
    let completedNow = false;
    let status = g.status;
    if (g.status === "active" && before < g.targetMinor && after >= g.targetMinor) {
      status = "completed";
      completedNow = true;
      await tx.update(goals).set({ status, completedAt: new Date(), version: g.version + 1, updatedAt: new Date() }).where(eq(goals.id, id));
    } else if (g.status === "completed" && after < g.targetMinor) {
      status = "active"; // back in progress; the completion notice is not sent again
      await tx.update(goals).set({ status, version: g.version + 1, updatedAt: new Date() }).where(eq(goals.id, id));
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: amountMinor > 0n ? "goal.contributed" : "goal.withdrawn", entityType: "goal", entityId: id, after: { amount: dec(amountMinor, g.currency), saved: dec(after, g.currency), transferTransactionId: transferId }, request });
    // Milestones crossed upward by this move (each is notified once ever, by its key).
    const crossed = g.milestones.filter((m) => before * 100n < g.targetMinor * BigInt(m) && after * 100n >= g.targetMinor * BigInt(m));
    return { goal: toView({ ...g, status }, after, await today(ctx, tx)), completedNow, crossed };
  });
  for (const m of result.crossed) {
    await notifyOnce(ctx.userId, "goal_milestone", `goal:${id}:milestone:${m}`, { title: "مرحلة هدف", text: `وصلت ${m}٪ من هدف «${result.goal.name}».`, url: `/app/w/${ctx.tenantId}/goals` });
  }
  if (result.completedNow) {
    // M18-F09: once per goal, whatever later withdrawals/contributions do.
    await notifyOnce(ctx.userId, "goal_completed", `goal:${id}:completed`, { title: "هدف مكتمل 🎉", text: `وصلت هدف «${result.goal.name}».`, url: `/app/w/${ctx.tenantId}/goals` });
  }
  const { warnings } = await listGoals(ctx);
  return { goal: result.goal, completedNow: result.completedNow, warnings };
}

export async function setGoalStatus(ctx: WorkspaceContext, id: string, action: "archive" | "unarchive", request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  return getDb().transaction(async (tx) => {
    const g = await lockGoal(tx, ctx, id);
    const saved = (await savedByGoal(tx, ctx, [id])).get(id) ?? 0n;
    const status = action === "archive" ? "archived" : saved >= g.targetMinor ? "completed" : "active";
    await tx.update(goals).set({ status, version: g.version + 1, updatedAt: new Date() }).where(eq(goals.id, id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: `goal.${action}d`, entityType: "goal", entityId: id, request });
    return toView({ ...g, status }, saved, await today(ctx, tx));
  });
}

/**
 * M18-F08: suggest how to split an amount across active goals in one currency,
 * highest priority first (then earliest due date). Nothing is saved until the
 * user applies the plan.
 */
export async function suggestFunding(ctx: WorkspaceContext, amount: string, currency: string) {
  assertPermission(ctx, "budgets:read");
  const cur = currency.toUpperCase();
  if (!isCurrencyCode(cur)) throw invalid("currency", "Unsupported currency", "invalid_currency");
  let left = parseAmountMinor(amount, cur, "amount");
  const { items } = await listGoals(ctx);
  const plan: { goalId: string; name: string; amount: string }[] = [];
  const order = items.filter((g) => g.status === "active" && g.currency === cur).sort((a, b) => a.priority - b.priority || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));
  for (const g of order) {
    if (left <= 0n) break;
    const give = g.remainingMinor < left ? g.remainingMinor : left;
    if (give > 0n) {
      plan.push({ goalId: g.id, name: g.name, amount: dec(give, cur) });
      left -= give;
    }
  }
  return { currency: cur, plan, unassigned: dec(left, cur) };
}

/**
 * M18-F10: what-if for one goal (new target, date or monthly amount) with no
 * write: the live goal is unchanged.
 */
export async function goalScenario(ctx: WorkspaceContext, id: string, input: { amount?: string | null; dueDate?: string | null; monthly?: string | null }) {
  assertPermission(ctx, "budgets:read");
  const db = getDb();
  const [g] = await db.select().from(goals).where(and(eq(goals.id, id), eq(goals.tenantId, ctx.tenantId)));
  if (!g) throw notFound("Goal not found");
  const saved = (await savedByGoal(db, ctx, [id])).get(id) ?? 0n;
  const t = await today(ctx, db);
  const tweaked = { ...g, targetMinor: input.amount ? parseAmountMinor(input.amount, g.currency as CurrencyCode, "amount") : g.targetMinor, dueDate: input.dueDate === undefined ? g.dueDate : input.dueDate };
  const view = toView(tweaked, saved, t);
  let projectedDate: string | null = null;
  if (input.monthly) {
    const monthly = parseAmountMinor(input.monthly, g.currency as CurrencyCode, "monthly");
    const months = Number(ceilDiv(view.remainingMinor, monthly));
    const [y, m, d] = t.split("-").map(Number);
    const target = new Date(Date.UTC(y, m - 1 + months, 1));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    projectedDate = `${target.toISOString().slice(0, 7)}-${String(Math.min(d, last)).padStart(2, "0")}`;
  }
  return { scenario: view, projectedDate, live: toView(g, saved, t) };
}

export async function setGoalMilestones(ctx: WorkspaceContext, id: string, milestones: number[], request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  return getDb().transaction(async (tx) => {
    const g = await lockGoal(tx, ctx, id);
    const list = cleanMilestones(milestones);
    await tx.update(goals).set({ milestones: list, version: g.version + 1, updatedAt: new Date() }).where(eq(goals.id, id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "goal.milestones_set", entityType: "goal", entityId: id, after: { milestones: list }, request });
    const saved = (await savedByGoal(tx, ctx, [id])).get(id) ?? 0n;
    return toView({ ...g, milestones: list }, saved, await today(ctx, tx));
  });
}

// ---------------------------------------------------------- challenges (F12)

/** Start of the week (Monday) or month containing `d`. */
function periodStart(d: string, period: "weekly" | "monthly") {
  if (period === "monthly") return `${d.slice(0, 7)}-01`;
  const dow = (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(d, -dow);
}
function nextPeriod(start: string, period: "weekly" | "monthly") {
  if (period === "weekly") return addDays(start, 7);
  const [y, m] = start.split("-").map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
}

export interface ChallengeView {
  period: "weekly" | "monthly";
  target: string;
  startDate: string;
  /** Consecutive finished periods (plus the current one once it is met) that reached the target. */
  streak: number;
  best: number;
  current: { from: string; saved: string; met: boolean };
  history: { from: string; saved: string; met: boolean }[];
}

/**
 * Pure: streak from real allocations only. A missed period just breaks the
 * streak; nothing is posted or invented (M18-F12).
 */
export function computeChallenge(c: { period: "weekly" | "monthly"; targetMinor: bigint; startDate: string }, allocations: { amountMinor: bigint; allocatedOn: string }[], today: string, currency: string): ChallengeView {
  const periods: { from: string; savedMinor: bigint }[] = [];
  for (let p = periodStart(c.startDate, c.period); p <= today; p = nextPeriod(p, c.period)) {
    const end = nextPeriod(p, c.period);
    const saved = allocations.filter((a) => a.allocatedOn >= p && a.allocatedOn < end && a.allocatedOn >= c.startDate).reduce((s, a) => s + a.amountMinor, 0n);
    periods.push({ from: p, savedMinor: saved });
  }
  const met = (x: { savedMinor: bigint }) => x.savedMinor >= c.targetMinor;
  const cur = periods.at(-1)!;
  const finished = periods.slice(0, -1);
  let streak = 0;
  for (let i = finished.length - 1; i >= 0 && met(finished[i]); i--) streak++;
  if (met(cur)) streak++;
  let best = 0;
  let run = 0;
  for (const x of periods) {
    run = met(x) ? run + 1 : 0;
    best = Math.max(best, run);
  }
  const view = (x: { from: string; savedMinor: bigint }) => ({ from: x.from, saved: dec(x.savedMinor, currency), met: met(x) });
  return { period: c.period, target: dec(c.targetMinor, currency), startDate: c.startDate, streak, best, current: view(cur), history: periods.slice(-8).map(view) };
}

export async function goalChallenge(ctx: WorkspaceContext, goalId: string): Promise<ChallengeView | null> {
  assertPermission(ctx, "budgets:read");
  const db = getDb();
  const [c] = await db.select().from(goalChallenges).where(and(eq(goalChallenges.goalId, goalId), eq(goalChallenges.tenantId, ctx.tenantId)));
  if (!c) return null;
  const [g] = await db.select({ currency: goals.currency }).from(goals).where(eq(goals.id, goalId));
  const allocs = await db.select({ amountMinor: goalAllocations.amountMinor, allocatedOn: goalAllocations.allocatedOn }).from(goalAllocations).where(eq(goalAllocations.goalId, goalId));
  return computeChallenge(c, allocs, await today(ctx, db), g.currency);
}

export async function setChallenge(ctx: WorkspaceContext, goalId: string, input: { period: "weekly" | "monthly"; amount: string; startDate?: string | null } | null, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  await getDb().transaction(async (tx) => {
    const g = await lockGoal(tx, ctx, goalId);
    if (!input) {
      await tx.delete(goalChallenges).where(eq(goalChallenges.goalId, goalId));
    } else {
      const targetMinor = parseAmountMinor(input.amount, g.currency as CurrencyCode, "amount");
      const startDate = input.startDate || (await today(ctx, tx));
      await tx
        .insert(goalChallenges)
        .values({ tenantId: ctx.tenantId, goalId, period: input.period, targetMinor, startDate })
        .onConflictDoUpdate({ target: goalChallenges.goalId, set: { period: input.period, targetMinor, startDate } });
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: input ? "goal.challenge_set" : "goal.challenge_removed", entityType: "goal", entityId: goalId, after: input ?? undefined, request });
  });
  return goalChallenge(ctx, goalId);
}
