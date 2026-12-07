import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { todayIn, addDays } from "@/lib/capture/parse";
import { occurrencesBetween, type Schedule } from "@/lib/commitments/schedule";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { captureDrafts, categories, commitmentOccurrences, commitmentReschedules, commitments, financialAccounts, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { parseAmountMinor, workspaceMoneySettings } from "./ledger";

/**
 * Phase 3 commitments (M14): planned recurring bills and income.
 *
 * Planned occurrences are COMPUTED from the schedule and are never money.
 * Only a resolved occurrence is stored: `drafted` (a draft was prepared to
 * pay it), `paid` (matched to a real posted transaction) or `skipped`.
 * Actual reports read the ledger only, so a paid rent appears once (M14-F09).
 */

export interface CommitmentInput {
  kind: "expense" | "income";
  name: string;
  amount: string;
  currency: string;
  categoryId?: string | null;
  financialAccountId?: string | null;
  frequency: "once" | "weekly" | "monthly" | "yearly";
  interval?: number;
  startDate: string;
  endDate?: string | null;
  monthEndRule?: "last_day" | "skip";
  trialEndsOn?: string | null;
  cancelBy?: string | null;
}

export interface CommitmentView {
  id: string;
  kind: "expense" | "income";
  name: string;
  amount: string;
  amountMinor: bigint;
  currency: string;
  categoryId: string | null;
  financialAccountId: string | null;
  frequency: Schedule["frequency"];
  interval: number;
  startDate: string;
  endDate: string | null;
  monthEndRule: Schedule["monthEndRule"];
  status: "active" | "paused" | "cancelled";
  /** Comparable yearly cost in the commitment currency (M14-F03/F10). Zero for a one-off. */
  annualizedMinor: bigint;
  nextDue: string | null;
  trialEndsOn: string | null;
  cancelBy: string | null;
  version: number;
}

export interface OccurrenceView {
  commitmentId: string;
  name: string;
  kind: "expense" | "income";
  /** The schedule date: the key every action uses. */
  dueDate: string;
  /** M14-F07: when this one occurrence was moved, the date it is now due (else null). */
  movedTo: string | null;
  amount: string;
  currency: string;
  /** planned (not yet resolved) or the stored resolution. */
  state: "planned" | "overdue" | "drafted" | "paid" | "skipped";
  draftId: string | null;
  transactionId: string | null;
}

const LOOKBACK_DAYS = 62;

const scheduleOf = (c: typeof commitments.$inferSelect): Schedule => ({
  frequency: c.frequency,
  interval: c.interval,
  startDate: c.startDate,
  endDate: c.endDate,
  monthEndRule: c.monthEndRule,
});

/** Yearly multiplier for a schedule; exact integer math in minor units. */
export function annualize(amountMinor: bigint, frequency: Schedule["frequency"], interval: number): bigint {
  const n = BigInt(Math.max(1, interval));
  switch (frequency) {
    case "weekly":
      return (amountMinor * 52n) / n;
    case "monthly":
      return (amountMinor * 12n) / n;
    case "yearly":
      return amountMinor / n;
    default:
      return 0n;
  }
}

function toView(c: typeof commitments.$inferSelect, today: string): CommitmentView {
  const cur = c.currency as CurrencyCode;
  const next = c.status === "active" ? (occurrencesBetween(scheduleOf(c), today, addDays(today, 800))[0] ?? null) : null;
  return {
    id: c.id,
    kind: c.kind,
    name: c.name,
    amount: Money.ofMinor(c.amountMinor, cur).toDecimalString(),
    amountMinor: c.amountMinor,
    currency: c.currency,
    categoryId: c.categoryId,
    financialAccountId: c.financialAccountId,
    frequency: c.frequency,
    interval: c.interval,
    startDate: c.startDate,
    endDate: c.endDate,
    monthEndRule: c.monthEndRule,
    status: c.status,
    annualizedMinor: c.status === "cancelled" ? 0n : annualize(c.amountMinor, c.frequency, c.interval),
    nextDue: next,
    trialEndsOn: c.trialEndsOn,
    cancelBy: c.cancelBy,
    version: c.version,
  };
}

async function validateRefs(ctx: WorkspaceContext, db: DbExecutor, kind: "expense" | "income", categoryId?: string | null, accountId?: string | null) {
  if (categoryId) {
    const [c] = await db.select({ kind: categories.kind, archivedAt: categories.archivedAt }).from(categories).where(and(eq(categories.id, categoryId), eq(categories.tenantId, ctx.tenantId)));
    if (!c || c.archivedAt) throw validationFailed([{ path: ["categoryId"], message: "Category not found in this workspace", code: "not_found" }]);
    if (c.kind !== kind) throw validationFailed([{ path: ["categoryId"], message: "Category kind does not match", code: "invalid_category" }]);
  }
  if (accountId) {
    const [a] = await db.select({ archivedAt: financialAccounts.archivedAt }).from(financialAccounts).where(and(eq(financialAccounts.id, accountId), eq(financialAccounts.tenantId, ctx.tenantId)));
    if (!a || a.archivedAt) throw validationFailed([{ path: ["financialAccountId"], message: "Account not found in this workspace", code: "not_found" }]);
  }
}

export async function createCommitment(ctx: WorkspaceContext, input: CommitmentInput, request?: RequestMeta): Promise<CommitmentView> {
  assertPermission(ctx, "budgets:write");
  const currency = input.currency.toUpperCase();
  if (!isCurrencyCode(currency)) throw validationFailed([{ path: ["currency"], message: "Unsupported currency", code: "invalid_currency" }]);
  const amountMinor = parseAmountMinor(input.amount, currency);
  if (input.endDate && input.endDate < input.startDate) throw validationFailed([{ path: ["endDate"], message: "End date is before the start date", code: "invalid" }]);
  return getDb().transaction(async (tx) => {
    await validateRefs(ctx, tx, input.kind, input.categoryId, input.financialAccountId);
    const [row] = await tx
      .insert(commitments)
      .values({
        tenantId: ctx.tenantId,
        kind: input.kind,
        name: input.name.trim(),
        amountMinor,
        currency,
        categoryId: input.categoryId || null,
        financialAccountId: input.financialAccountId || null,
        frequency: input.frequency,
        interval: input.interval ?? 1,
        startDate: input.startDate,
        endDate: input.endDate || null,
        monthEndRule: input.monthEndRule ?? "last_day",
        trialEndsOn: input.trialEndsOn || null,
        cancelBy: input.cancelBy || null,
        createdByUserId: ctx.userId,
      })
      .returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "commitment.created", entityType: "commitment", entityId: row.id, after: { name: row.name, frequency: row.frequency }, request });
    const { timezone } = await workspaceMoneySettings(ctx, tx);
    return toView(row, todayIn(timezone));
  });
}

export async function listCommitments(ctx: WorkspaceContext, db: DbExecutor = getDb()) {
  assertPermission(ctx, "budgets:read");
  const { timezone, base } = await workspaceMoneySettings(ctx, db);
  const today = todayIn(timezone);
  const rows = await db.select().from(commitments).where(eq(commitments.tenantId, ctx.tenantId)).orderBy(asc(commitments.status), asc(commitments.name));
  const items = rows.map((r) => toView(r, today));
  // Annualized totals per currency (no FX is guessed for a planned amount).
  const totals = new Map<string, { expense: bigint; income: bigint }>();
  for (const i of items) {
    const t = totals.get(i.currency) ?? { expense: 0n, income: 0n };
    t[i.kind] += i.annualizedMinor;
    totals.set(i.currency, t);
  }
  return { items, today, baseCurrency: base, annualized: [...totals].map(([currency, t]) => ({ currency, expenseMinor: t.expense, incomeMinor: t.income })) };
}

/**
 * Due occurrences between `today - 62 days` and `today + days`: unresolved
 * past ones are `overdue`; resolved ones show their stored state.
 */
export async function upcomingOccurrences(ctx: WorkspaceContext, days = 31, db: DbExecutor = getDb()): Promise<{ today: string; items: OccurrenceView[] }> {
  const { timezone } = await workspaceMoneySettings(ctx, db);
  const today = todayIn(timezone);
  return occurrencesInRange(ctx, addDays(today, -LOOKBACK_DAYS), addDays(today, Math.max(1, Math.min(366, days))), db);
}

/** Planned + resolved occurrences between two dates (inclusive), with moves applied (M13 calendar, M14). */
export async function occurrencesInRange(ctx: WorkspaceContext, from: string, to: string, db: DbExecutor = getDb()): Promise<{ today: string; items: OccurrenceView[] }> {
  assertPermission(ctx, "budgets:read");
  const { timezone } = await workspaceMoneySettings(ctx, db);
  const today = todayIn(timezone);
  const rows = await db.select().from(commitments).where(and(eq(commitments.tenantId, ctx.tenantId), eq(commitments.status, "active")));
  if (rows.length === 0) return { today, items: [] };
  const resolved = await db
    .select()
    .from(commitmentOccurrences)
    .where(and(eq(commitmentOccurrences.tenantId, ctx.tenantId), inArray(commitmentOccurrences.commitmentId, rows.map((r) => r.id))));
  const moves = await db
    .select()
    .from(commitmentReschedules)
    .where(and(eq(commitmentReschedules.tenantId, ctx.tenantId), inArray(commitmentReschedules.commitmentId, rows.map((r) => r.id))));
  const items: OccurrenceView[] = [];
  for (const c of rows) {
    for (const due of occurrencesBetween(scheduleOf(c), from, to)) {
      const r = resolved.find((x) => x.commitmentId === c.id && x.dueDate === due);
      const movedTo = moves.find((m) => m.commitmentId === c.id && m.originalDate === due)?.newDate ?? null;
      const effective = movedTo ?? due;
      if (!r && effective < today && due < c.createdAt.toISOString().slice(0, 10)) continue; // before the plan existed
      items.push({
        commitmentId: c.id,
        name: c.name,
        kind: c.kind,
        dueDate: due,
        movedTo,
        amount: Money.ofMinor(c.amountMinor, c.currency as CurrencyCode).toDecimalString(),
        currency: c.currency,
        state: r ? r.status : effective < today ? "overdue" : "planned",
        draftId: r?.draftId ?? null,
        transactionId: r?.transactionId ?? null,
      });
    }
  }
  // Occurrences moved INTO the window from a date outside it (M14-F07).
  for (const m of moves) {
    if (m.newDate < from || m.newDate > to || (m.originalDate >= from && m.originalDate <= to)) continue;
    const c = rows.find((x) => x.id === m.commitmentId);
    if (!c || !occurrencesBetween(scheduleOf(c), m.originalDate, m.originalDate).includes(m.originalDate)) continue;
    const r = resolved.find((x) => x.commitmentId === c.id && x.dueDate === m.originalDate);
    items.push({
      commitmentId: c.id,
      name: c.name,
      kind: c.kind,
      dueDate: m.originalDate,
      movedTo: m.newDate,
      amount: Money.ofMinor(c.amountMinor, c.currency as CurrencyCode).toDecimalString(),
      currency: c.currency,
      state: r ? r.status : m.newDate < today ? "overdue" : "planned",
      draftId: r?.draftId ?? null,
      transactionId: r?.transactionId ?? null,
    });
  }
  const eff = (o: OccurrenceView) => o.movedTo ?? o.dueDate;
  items.sort((a, b) => (eff(a) < eff(b) ? -1 : eff(a) > eff(b) ? 1 : a.name.localeCompare(b.name)));
  return { today, items };
}

async function lockCommitment(tx: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [c] = await tx.select().from(commitments).where(and(eq(commitments.id, id), eq(commitments.tenantId, ctx.tenantId))).for("update");
  if (!c) throw notFound("Commitment not found");
  return c;
}

function assertDue(c: typeof commitments.$inferSelect, dueDate: string) {
  if (!occurrencesBetween(scheduleOf(c), dueDate, dueDate).includes(dueDate)) {
    throw validationFailed([{ path: ["dueDate"], message: "Not a due date of this commitment", code: "invalid_occurrence" }]);
  }
}

/** Pause, resume or cancel (M14-F06). History (paid occurrences, transactions) is never deleted. */
export async function setCommitmentStatus(ctx: WorkspaceContext, id: string, status: "active" | "paused" | "cancelled", request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  return getDb().transaction(async (tx) => {
    const c = await lockCommitment(tx, ctx, id);
    if (c.status === "cancelled" && status !== "cancelled") throw conflict("A cancelled commitment cannot be resumed; create a new one");
    const [u] = await tx.update(commitments).set({ status, version: c.version + 1, updatedAt: new Date() }).where(eq(commitments.id, id)).returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: `commitment.${status === "active" ? "resumed" : status}`, entityType: "commitment", entityId: id, before: { status: c.status }, after: { status }, request });
    const { timezone } = await workspaceMoneySettings(ctx, tx);
    return toView(u, todayIn(timezone));
  });
}

/**
 * "Pay" prepares a DRAFT for one occurrence through the normal capture
 * pipeline (still needs the explicit post step). Repeating returns the same draft.
 */
export async function prepareOccurrenceDraft(ctx: WorkspaceContext, id: string, dueDate: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  return getDb().transaction(async (tx) => {
    const c = await lockCommitment(tx, ctx, id);
    if (c.status !== "active") throw conflict("This commitment is not active");
    assertDue(c, dueDate);
    const [existing] = await tx.select().from(commitmentOccurrences).where(and(eq(commitmentOccurrences.commitmentId, id), eq(commitmentOccurrences.dueDate, dueDate)));
    if (existing?.status === "drafted" && existing.draftId) return { draftId: existing.draftId, created: false };
    if (existing) throw conflict(`This occurrence is already ${existing.status}`);
    const [d] = await tx
      .insert(captureDrafts)
      .values({
        tenantId: ctx.tenantId,
        createdByUserId: ctx.userId,
        channel: "manual",
        kind: c.kind,
        amountMinor: c.amountMinor,
        currency: c.currency,
        occurredOn: dueDate,
        categoryId: c.categoryId,
        financialAccountId: c.financialAccountId,
        description: c.name,
        commitmentId: c.id,
        commitmentDueDate: dueDate,
        sourceEventKey: `commitment:${c.id}:${dueDate}`,
      })
      .returning({ id: captureDrafts.id });
    await tx.insert(commitmentOccurrences).values({ tenantId: ctx.tenantId, commitmentId: c.id, dueDate, status: "drafted", draftId: d.id });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "commitment.occurrence_drafted", entityType: "commitment", entityId: c.id, metadata: { dueDate, draftId: d.id }, request });
    return { draftId: d.id, created: true };
  });
}

/** Called inside postDraft when the posted draft came from a commitment. */
export async function markOccurrencePaid(tx: DbExecutor, ctx: WorkspaceContext, commitmentId: string, dueDate: string, transactionId: string) {
  await tx
    .insert(commitmentOccurrences)
    .values({ tenantId: ctx.tenantId, commitmentId, dueDate, status: "paid", transactionId })
    .onConflictDoUpdate({
      target: [commitmentOccurrences.commitmentId, commitmentOccurrences.dueDate],
      set: { status: "paid", transactionId, updatedAt: new Date() },
    });
}

/** A discarded draft frees its occurrence so it shows as planned/overdue again. */
export async function releaseOccurrenceDraft(tx: DbExecutor, draftId: string) {
  await tx.delete(commitmentOccurrences).where(and(eq(commitmentOccurrences.draftId, draftId), eq(commitmentOccurrences.status, "drafted")));
}

/** Matches an existing posted transaction to one occurrence (M14-F09). */
export async function matchOccurrence(ctx: WorkspaceContext, id: string, dueDate: string, transactionId: string, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  assertPermission(ctx, "transactions:read");
  return getDb().transaction(async (tx) => {
    const c = await lockCommitment(tx, ctx, id);
    assertDue(c, dueDate);
    const [t] = await tx.select().from(transactions).where(and(eq(transactions.id, transactionId), eq(transactions.tenantId, ctx.tenantId)));
    if (!t) throw validationFailed([{ path: ["transactionId"], message: "Transaction not found in this workspace", code: "not_found" }]);
    if (!["posted", "reconciled"].includes(t.status) || t.kind !== c.kind) throw validationFailed([{ path: ["transactionId"], message: `Choose a posted ${c.kind}`, code: "invalid_transaction" }]);
    const [taken] = await tx.select({ id: commitmentOccurrences.id }).from(commitmentOccurrences).where(eq(commitmentOccurrences.transactionId, transactionId));
    if (taken) throw conflict("This transaction is already matched to a commitment");
    const [existing] = await tx.select().from(commitmentOccurrences).where(and(eq(commitmentOccurrences.commitmentId, id), eq(commitmentOccurrences.dueDate, dueDate)));
    if (existing?.status === "paid") throw conflict("This occurrence is already paid");
    if (existing?.draftId) {
      // The prepared draft is no longer needed.
      await tx.update(captureDrafts).set({ status: "discarded", updatedAt: new Date() }).where(and(eq(captureDrafts.id, existing.draftId), eq(captureDrafts.status, "draft")));
    }
    await markOccurrencePaid(tx, ctx, id, dueDate, transactionId);
    await tx.update(commitmentOccurrences).set({ draftId: null }).where(and(eq(commitmentOccurrences.commitmentId, id), eq(commitmentOccurrences.dueDate, dueDate)));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "commitment.occurrence_matched", entityType: "commitment", entityId: id, metadata: { dueDate, transactionId }, request });
    return { commitmentId: id, dueDate, state: "paid" as const, transactionId };
  });
}

/** Skips one occurrence (exception, M14-F07); later dates are unchanged. */
export async function skipOccurrence(ctx: WorkspaceContext, id: string, dueDate: string, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  return getDb().transaction(async (tx) => {
    const c = await lockCommitment(tx, ctx, id);
    assertDue(c, dueDate);
    const [existing] = await tx.select().from(commitmentOccurrences).where(and(eq(commitmentOccurrences.commitmentId, id), eq(commitmentOccurrences.dueDate, dueDate)));
    if (existing?.status === "paid") throw conflict("A paid occurrence cannot be skipped");
    if (existing?.status === "skipped") return { commitmentId: id, dueDate, state: "skipped" as const };
    if (existing?.draftId) {
      await tx.update(captureDrafts).set({ status: "discarded", updatedAt: new Date() }).where(and(eq(captureDrafts.id, existing.draftId), eq(captureDrafts.status, "draft")));
      await tx.update(commitmentOccurrences).set({ status: "skipped", draftId: null, updatedAt: new Date() }).where(eq(commitmentOccurrences.id, existing.id));
    } else {
      await tx.insert(commitmentOccurrences).values({ tenantId: ctx.tenantId, commitmentId: id, dueDate, status: "skipped" });
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "commitment.occurrence_skipped", entityType: "commitment", entityId: id, metadata: { dueDate }, request });
    return { commitmentId: id, dueDate, state: "skipped" as const };
  });
}

/**
 * M14-F07: move ONE occurrence to another date (e.g. rent paid on the 3rd
 * instead of the 1st). Later dates are unchanged. Moving back to the original
 * date removes the exception. A paid or skipped occurrence cannot be moved.
 */
export async function rescheduleOccurrence(ctx: WorkspaceContext, id: string, dueDate: string, newDate: string, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  const days = Math.abs((Date.parse(newDate) - Date.parse(dueDate)) / 86_400_000);
  if (!Number.isFinite(days) || days > 366) throw validationFailed([{ path: ["newDate"], message: "Move within one year of the due date", code: "invalid" }]);
  return getDb().transaction(async (tx) => {
    const c = await lockCommitment(tx, ctx, id);
    assertDue(c, dueDate);
    const [existing] = await tx.select().from(commitmentOccurrences).where(and(eq(commitmentOccurrences.commitmentId, id), eq(commitmentOccurrences.dueDate, dueDate)));
    if (existing?.status === "paid" || existing?.status === "skipped") throw conflict(`A ${existing.status} occurrence cannot be moved`);
    await tx.delete(commitmentReschedules).where(and(eq(commitmentReschedules.commitmentId, id), eq(commitmentReschedules.originalDate, dueDate)));
    if (newDate !== dueDate) await tx.insert(commitmentReschedules).values({ tenantId: ctx.tenantId, commitmentId: id, originalDate: dueDate, newDate });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "commitment.occurrence_rescheduled", entityType: "commitment", entityId: id, metadata: { dueDate, newDate }, request });
    return { commitmentId: id, dueDate, movedTo: newDate === dueDate ? null : newDate };
  });
}

/** M14-F05: set or clear the trial end and the cancel-by deadline. */
export async function setCommitmentDeadlines(ctx: WorkspaceContext, id: string, input: { trialEndsOn: string | null; cancelBy: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  return getDb().transaction(async (tx) => {
    const c = await lockCommitment(tx, ctx, id);
    const [u] = await tx
      .update(commitments)
      .set({ trialEndsOn: input.trialEndsOn, cancelBy: input.cancelBy, version: c.version + 1, updatedAt: new Date() })
      .where(eq(commitments.id, id))
      .returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "commitment.deadlines_set", entityType: "commitment", entityId: id, before: { trialEndsOn: c.trialEndsOn, cancelBy: c.cancelBy }, after: input, request });
    const { timezone } = await workspaceMoneySettings(ctx, tx);
    return toView(u, todayIn(timezone));
  });
}

/** Active commitments with a trial end or cancel-by date between `from` and `to` (inclusive). */
export async function deadlinesBetween(ctx: WorkspaceContext, from: string, to: string) {
  assertPermission(ctx, "budgets:read");
  const rows = await getDb().select().from(commitments).where(and(eq(commitments.tenantId, ctx.tenantId), eq(commitments.status, "active")));
  const out: { commitmentId: string; name: string; type: "trial" | "cancel_by"; date: string }[] = [];
  for (const c of rows) {
    if (c.trialEndsOn && c.trialEndsOn >= from && c.trialEndsOn <= to) out.push({ commitmentId: c.id, name: c.name, type: "trial", date: c.trialEndsOn });
    if (c.cancelBy && c.cancelBy >= from && c.cancelBy <= to) out.push({ commitmentId: c.id, name: c.name, type: "cancel_by", date: c.cancelBy });
  }
  return out;
}
