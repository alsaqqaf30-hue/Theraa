import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { bnplCharges, bnplInstallments, bnplPlans, categories, ledgerAccounts, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { accountForPosting, nextCode, parseAmountMinor, postTransaction, systemLedger, workspaceMoneySettings, type LineInput } from "./ledger";
import { addMonths, ensureCategory, line } from "./loans";

/**
 * Installments and BNPL (M16), e.g. Tabby / Tamara entered by hand.
 *
 * - The purchase is an expense ONCE, on the purchase date, in its category
 *   (M16-F02): DR expense (full price) / CR cash (down payment) + CR the
 *   plan's liability (the rest). Paying installments never adds expense, so
 *   a 400 purchase stays 400, not 800.
 * - An installment payment reduces the liability by its principal; an
 *   explicit provider fee on that installment is a separate expense.
 *   A payment matches one installment once (M16-F03).
 * - Late fees are their own expense, never a principal reduction (M16-F06).
 * - Early settlement needs the provider's confirmation, pays what is left
 *   and closes every unpaid installment (M16-F07).
 * - Nothing is sent to or read from a provider: this is a manual register.
 */

const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());

type Plan = typeof bnplPlans.$inferSelect;
type Inst = typeof bnplInstallments.$inferSelect;

export type BnplInstallmentState = "paid" | "settled" | "overdue" | "due_today" | "upcoming";
export interface BnplInstallmentView {
  no: number;
  dueDate: string;
  amount: string;
  fee: string;
  amountMinor: bigint;
  feeMinor: bigint;
  state: BnplInstallmentState;
  paidOn: string | null;
}
export interface BnplPlanView {
  id: string;
  provider: string;
  merchant: string;
  purchaseDate: string;
  currency: string;
  price: string;
  downPayment: string;
  financed: string;
  fees: string;
  outstanding: string;
  outstandingMinor: bigint;
  lateFees: string;
  state: "active" | "paid_off" | "settled_early";
  categoryId: string;
  categoryNameAr: string | null;
  cashAccountId: string | null;
  installments: BnplInstallmentView[];
  nextDue: { no: number; dueDate: string; amount: string; total: string } | null;
}

async function liveTxnIds(db: DbExecutor, tenantId: string, ids: (string | null)[]) {
  const list = ids.filter((x): x is string => !!x);
  if (list.length === 0) return new Set<string>();
  const rows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.tenantId, tenantId), inArray(transactions.id, list), inArray(transactions.status, ["posted", "reconciled"])));
  return new Set(rows.map((r) => r.id));
}

export function buildPlanView(p: Plan, insts: Inst[], live: Set<string>, lateFeesMinor: bigint, catName: string | null, today: string): BnplPlanView {
  const cur = p.currency;
  const settled = !!p.settlementTransactionId && live.has(p.settlementTransactionId);
  const installments: BnplInstallmentView[] = insts
    .sort((a, b) => a.no - b.no)
    .map((i) => {
      const paid = !!i.paymentTransactionId && live.has(i.paymentTransactionId);
      const state: BnplInstallmentState = paid ? "paid" : settled ? "settled" : i.dueDate < today ? "overdue" : i.dueDate === today ? "due_today" : "upcoming";
      return { no: i.no, dueDate: i.dueDate, amount: dec(i.amountMinor, cur), fee: dec(i.feeMinor, cur), amountMinor: i.amountMinor, feeMinor: i.feeMinor, state, paidOn: paid ? i.paidOn : null };
    });
  const unpaid = installments.filter((i) => i.state !== "paid" && i.state !== "settled");
  const outstanding = unpaid.reduce((a, i) => a + i.amountMinor, 0n);
  const next = unpaid[0];
  return {
    id: p.id,
    provider: p.provider,
    merchant: p.merchant,
    purchaseDate: p.purchaseDate,
    currency: cur,
    price: dec(p.priceMinor, cur),
    downPayment: dec(p.downPaymentMinor, cur),
    financed: dec(p.priceMinor - p.downPaymentMinor, cur),
    fees: dec(insts.reduce((a, i) => a + i.feeMinor, 0n), cur),
    outstanding: dec(outstanding, cur),
    outstandingMinor: outstanding,
    lateFees: dec(lateFeesMinor, cur),
    state: settled ? "settled_early" : unpaid.length === 0 ? "paid_off" : "active",
    categoryId: p.categoryId,
    categoryNameAr: catName,
    cashAccountId: p.cashAccountId,
    installments,
    nextDue: next ? { no: next.no, dueDate: next.dueDate, amount: next.amount, total: dec(next.amountMinor + next.feeMinor, cur) } : null,
  };
}

export async function listPlans(ctx: WorkspaceContext, db: DbExecutor = getDb()): Promise<BnplPlanView[]> {
  assertPermission(ctx, "reports:read");
  const today = todayIn((await workspaceMoneySettings(ctx, db)).timezone);
  const plans = await db
    .select({ p: bnplPlans, cat: categories.nameAr })
    .from(bnplPlans)
    .leftJoin(categories, eq(categories.id, bnplPlans.categoryId))
    .where(eq(bnplPlans.tenantId, ctx.tenantId))
    .orderBy(asc(bnplPlans.purchaseDate), asc(bnplPlans.createdAt));
  if (plans.length === 0) return [];
  const ids = plans.map((r) => r.p.id);
  const insts = await db.select().from(bnplInstallments).where(and(eq(bnplInstallments.tenantId, ctx.tenantId), inArray(bnplInstallments.planId, ids)));
  const charges = await db.select().from(bnplCharges).where(and(eq(bnplCharges.tenantId, ctx.tenantId), inArray(bnplCharges.planId, ids)));
  const live = await liveTxnIds(db, ctx.tenantId, [...insts.map((i) => i.paymentTransactionId), ...plans.map((r) => r.p.settlementTransactionId), ...charges.map((c) => c.transactionId)]);
  return plans.map(({ p, cat }) => {
    const late = charges.filter((c) => c.planId === p.id && live.has(c.transactionId)).reduce((a, c) => a + c.amountMinor, 0n);
    return buildPlanView(p, insts.filter((i) => i.planId === p.id), live, late, cat, today);
  });
}

export async function getPlan(ctx: WorkspaceContext, id: string) {
  const v = (await listPlans(ctx)).find((p) => p.id === id);
  if (!v) throw notFound("Installment plan not found");
  return v;
}

/** Unpaid installments due in [from, to], sorted by date then provider (M16-F05). */
export async function bnplDueBetween(ctx: WorkspaceContext, from: string, to: string) {
  const out: { planId: string; provider: string; merchant: string; no: number; dueDate: string; total: string; totalMinor: bigint; currency: string; state: BnplInstallmentState }[] = [];
  for (const p of await listPlans(ctx)) {
    for (const i of p.installments) {
      if (i.state === "paid" || i.state === "settled" || i.dueDate < from || i.dueDate > to) continue;
      out.push({ planId: p.id, provider: p.provider, merchant: p.merchant, no: i.no, dueDate: i.dueDate, total: dec(i.amountMinor + i.feeMinor, p.currency), totalMinor: i.amountMinor + i.feeMinor, currency: p.currency, state: i.state });
    }
  }
  return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.provider.localeCompare(b.provider) || a.no - b.no);
}

/** Outstanding by provider and what falls due in 30/60/90 days, from unpaid schedules only (M16-F08). */
export async function bnplExposure(ctx: WorkspaceContext) {
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const plans = await listPlans(ctx);
  const byProvider = new Map<string, bigint>();
  const windows = { d30: 0n, d60: 0n, d90: 0n, overdue: 0n };
  for (const p of plans) {
    for (const i of p.installments) {
      if (i.state === "paid" || i.state === "settled") continue;
      const due = i.amountMinor + i.feeMinor;
      byProvider.set(p.provider, (byProvider.get(p.provider) ?? 0n) + i.amountMinor);
      if (i.dueDate < today) windows.overdue += due;
      if (i.dueDate <= addDays(today, 30)) windows.d30 += due;
      if (i.dueDate <= addDays(today, 60)) windows.d60 += due;
      if (i.dueDate <= addDays(today, 90)) windows.d90 += due;
    }
  }
  const total = [...byProvider.values()].reduce((a, b) => a + b, 0n);
  return {
    currency: base,
    outstanding: dec(total, base),
    outstandingMinor: total,
    byProvider: [...byProvider.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([provider, m]) => ({ provider, outstanding: dec(m, base), outstandingMinor: m })),
    due30: dec(windows.d30, base),
    due60: dec(windows.d60, base),
    due90: dec(windows.d90, base),
    overdue: dec(windows.overdue, base),
    note: "المستحق خلال 30/60/90 يومًا يشمل المتأخر غير المدفوع والرسوم المحددة في الجدول",
  };
}

// -------------------------------------------------------------------- writes

export interface CreatePlanInput {
  provider: string;
  merchant: string;
  purchaseDate: string;
  price: string;
  downPayment?: string | null;
  currency: string;
  categoryId: string;
  cashAccountId?: string | null;
  /** Equal installments, monthly from firstDueDate (default: purchase date + 1 month). */
  count?: number | null;
  firstDueDate?: string | null;
  /** Or the provider's own schedule: unequal amounts and dates (M16-F04). */
  schedule?: { dueDate: string; amount: string; fee?: string | null }[] | null;
  /** Explicit fee per installment for equal schedules. */
  feePerInstallment?: string | null;
  notes?: string | null;
}

export async function createPlan(ctx: WorkspaceContext, input: CreatePlanInput, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  assertPermission(ctx, "transactions:post");
  const id = await getDb().transaction(async (tx) => {
    const { base } = await workspaceMoneySettings(ctx, tx);
    if (input.currency !== base) throw invalid("currency", `Installment plans are recorded in the workspace currency (${base})`, "currency_mismatch");
    const cur = base as CurrencyCode;
    const price = parseAmountMinor(input.price, cur, "price");
    const down = input.downPayment ? parseAmountMinor(input.downPayment, cur, "downPayment") : 0n;
    if (down >= price) throw invalid("downPayment", "The down payment must be less than the price", "too_big");
    const financed = price - down;

    let rows: { dueDate: string; amountMinor: bigint; feeMinor: bigint }[];
    if (input.schedule && input.schedule.length > 0) {
      rows = input.schedule.map((s, i) => ({ dueDate: s.dueDate, amountMinor: parseAmountMinor(s.amount, cur, `schedule.${i}.amount`), feeMinor: s.fee ? parseAmountMinor(s.fee, cur, `schedule.${i}.fee`) : 0n }));
      const sum = rows.reduce((a, r) => a + r.amountMinor, 0n);
      if (sum !== financed) throw invalid("schedule", `Installments must add up to the financed amount ${dec(financed, cur)} (fees are entered separately)`, "schedule_mismatch");
      if (rows.some((r) => r.dueDate < input.purchaseDate)) throw invalid("schedule", "An installment cannot be due before the purchase", "invalid_date");
    } else {
      const n = input.count ?? 4;
      if (n < 1 || n > 60) throw invalid("count", "Between 1 and 60 installments", "invalid");
      const first = input.firstDueDate || addMonths(input.purchaseDate, 1);
      if (first < input.purchaseDate) throw invalid("firstDueDate", "The first installment cannot be before the purchase", "invalid_date");
      const fee = input.feePerInstallment ? parseAmountMinor(input.feePerInstallment, cur, "feePerInstallment") : 0n;
      const each = financed / BigInt(n);
      rows = Array.from({ length: n }, (_, i) => ({ dueDate: addMonths(first, i), amountMinor: i === n - 1 ? financed - each * BigInt(n - 1) : each, feeMinor: fee }));
    }
    rows.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    if (rows.some((r) => r.amountMinor <= 0n)) throw invalid("schedule", "Each installment must be more than zero", "too_small");

    const [cat] = await tx.select({ kind: categories.kind, archivedAt: categories.archivedAt }).from(categories).where(and(eq(categories.id, input.categoryId), eq(categories.tenantId, ctx.tenantId)));
    if (!cat || cat.archivedAt || cat.kind !== "expense") throw invalid("categoryId", "Choose an expense category", "invalid_category");

    const parent = await systemLedger(tx, ctx.tenantId, "loan_principal");
    const provider = input.provider.trim();
    const merchant = input.merchant.trim();
    const [la] = await tx
      .insert(ledgerAccounts)
      .values({ tenantId: ctx.tenantId, code: await nextCode(tx, ctx.tenantId, "23"), nameAr: `تقسيط ${provider}: ${merchant}`.slice(0, 120), nameEn: `Installments ${provider}: ${merchant}`.slice(0, 120), accountClass: "liability", parentId: parent.id, currency: base })
      .returning({ id: ledgerAccounts.id });

    const expense = await systemLedger(tx, ctx.tenantId, "expense");
    const lines: LineInput[] = [line(expense.id, "debit", price, cur, input.categoryId)];
    if (down > 0n) {
      if (!input.cashAccountId) throw invalid("cashAccountId", "Choose the account the down payment came from", "missing");
      const acc = await accountForPosting(tx, ctx, input.cashAccountId, "cashAccountId");
      if (acc.currency !== cur) throw invalid("cashAccountId", `Choose a ${cur} account`, "currency_mismatch");
      lines.push(line(acc.ledgerAccountId, "credit", down, cur));
    } else if (input.cashAccountId) {
      await accountForPosting(tx, ctx, input.cashAccountId, "cashAccountId");
    }
    lines.push(line(la.id, "credit", financed, cur));
    const posted = await postTransaction(tx, ctx, {
      kind: "adjustment",
      occurredOn: input.purchaseDate,
      description: `شراء بالتقسيط: ${merchant} (${provider})`.slice(0, 200),
      amountMinor: price,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { bnpl: true },
      idempotencyKey: `bnpl-purchase:${la.id}`,
      lines,
    });
    const [plan] = await tx
      .insert(bnplPlans)
      .values({
        tenantId: ctx.tenantId, provider, merchant, purchaseDate: input.purchaseDate, priceMinor: price, downPaymentMinor: down, currency: cur, categoryId: input.categoryId,
        cashAccountId: input.cashAccountId || null, ledgerAccountId: la.id, purchaseTransactionId: posted.transactionId, notes: input.notes?.trim() || null, createdByUserId: ctx.userId,
      })
      .returning({ id: bnplPlans.id });
    await tx.insert(bnplInstallments).values(rows.map((r, i) => ({ tenantId: ctx.tenantId, planId: plan.id, no: i + 1, dueDate: r.dueDate, amountMinor: r.amountMinor, feeMinor: r.feeMinor })));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "bnpl.created", entityType: "bnpl_plan", entityId: plan.id, after: { provider, price: input.price, installments: rows.length }, request });
    return plan.id;
  });
  return getPlan(ctx, id);
}

async function lockPlan(tx: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [p] = await tx.select().from(bnplPlans).where(and(eq(bnplPlans.id, id), eq(bnplPlans.tenantId, ctx.tenantId))).for("update");
  if (!p) throw notFound("Installment plan not found");
  return p;
}

async function cashFor(tx: DbExecutor, ctx: WorkspaceContext, p: Plan, given: string | null | undefined) {
  const id = given || p.cashAccountId;
  if (!id) throw invalid("cashAccountId", "Choose the account the payment goes through", "missing");
  const acc = await accountForPosting(tx, ctx, id, "cashAccountId");
  if (acc.currency !== p.currency) throw invalid("cashAccountId", `Choose a ${p.currency} account`, "currency_mismatch");
  return acc;
}

/** Links one actual payment to one installment: principal reduces the liability, the fee is an expense (M16-F03). */
export async function payInstallment(ctx: WorkspaceContext, planId: string, input: { no: number; date: string; cashAccountId?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const p = await lockPlan(tx, ctx, planId);
    const cur = p.currency as CurrencyCode;
    const [inst] = await tx.select().from(bnplInstallments).where(and(eq(bnplInstallments.planId, p.id), eq(bnplInstallments.no, input.no))).for("update");
    if (!inst) throw invalid("no", "No such installment", "not_found");
    const live = await liveTxnIds(tx, ctx.tenantId, [inst.paymentTransactionId, p.settlementTransactionId]);
    if (inst.paymentTransactionId && live.has(inst.paymentTransactionId)) throw conflict("This installment is already paid");
    if (p.settlementTransactionId && live.has(p.settlementTransactionId)) throw conflict("This plan was settled early");
    const acc = await cashFor(tx, ctx, p, input.cashAccountId);
    const lines: LineInput[] = [line(p.ledgerAccountId, "debit", inst.amountMinor, cur)];
    if (inst.feeMinor > 0n) lines.push(line((await systemLedger(tx, ctx.tenantId, "expense")).id, "debit", inst.feeMinor, cur, await ensureCategory(tx, ctx.tenantId, "bnpl_fees", "expense", "رسوم التقسيط", "Installment fees")));
    lines.push(line(acc.ledgerAccountId, "credit", inst.amountMinor + inst.feeMinor, cur));
    const posted = await postTransaction(tx, ctx, {
      kind: "loan_repayment",
      occurredOn: input.date,
      description: `قسط ${inst.no} - ${p.provider}: ${p.merchant}`.slice(0, 200),
      amountMinor: inst.amountMinor + inst.feeMinor,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { bnplPlanId: p.id, installmentNo: inst.no },
      idempotencyKey: `bnpl-pay:${inst.id}:${crypto.randomUUID()}`,
      lines,
    });
    await tx.update(bnplInstallments).set({ paymentTransactionId: posted.transactionId, paidOn: input.date }).where(eq(bnplInstallments.id, inst.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "bnpl.installment_paid", entityType: "bnpl_plan", entityId: p.id, after: { no: inst.no }, request });
  });
  return getPlan(ctx, planId);
}

/** An actual late fee: its own expense, never a principal reduction (M16-F06). */
export async function recordLateFee(ctx: WorkspaceContext, planId: string, input: { date: string; amount: string; installmentNo?: number | null; cashAccountId?: string | null; note?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const p = await lockPlan(tx, ctx, planId);
    const cur = p.currency as CurrencyCode;
    const amount = parseAmountMinor(input.amount, cur, "amount");
    const acc = await cashFor(tx, ctx, p, input.cashAccountId);
    const posted = await postTransaction(tx, ctx, {
      kind: "adjustment",
      occurredOn: input.date,
      description: `رسوم تأخير - ${p.provider}: ${p.merchant}`.slice(0, 200),
      amountMinor: amount,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { bnplPlanId: p.id, lateFee: true },
      idempotencyKey: `bnpl-fee:${p.id}:${crypto.randomUUID()}`,
      lines: [line((await systemLedger(tx, ctx.tenantId, "expense")).id, "debit", amount, cur, await ensureCategory(tx, ctx.tenantId, "late_fees", "expense", "رسوم تأخير", "Late fees")), line(acc.ledgerAccountId, "credit", amount, cur)],
    });
    await tx.insert(bnplCharges).values({ tenantId: ctx.tenantId, planId: p.id, kind: "late_fee", installmentNo: input.installmentNo ?? null, chargedOn: input.date, amountMinor: amount, transactionId: posted.transactionId, note: input.note?.trim() || null, createdByUserId: ctx.userId });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "bnpl.late_fee", entityType: "bnpl_plan", entityId: p.id, after: { amount: input.amount }, request });
  });
  return getPlan(ctx, planId);
}

/** Provider changed a due date (M16-F06 schedule change). Only unpaid installments. */
export async function moveInstallment(ctx: WorkspaceContext, planId: string, input: { no: number; dueDate: string }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const p = await lockPlan(tx, ctx, planId);
    if (input.dueDate < p.purchaseDate) throw invalid("dueDate", "Cannot be before the purchase", "invalid_date");
    const [inst] = await tx.select().from(bnplInstallments).where(and(eq(bnplInstallments.planId, p.id), eq(bnplInstallments.no, input.no)));
    if (!inst) throw invalid("no", "No such installment", "not_found");
    const live = await liveTxnIds(tx, ctx.tenantId, [inst.paymentTransactionId, p.settlementTransactionId]);
    if ((inst.paymentTransactionId && live.has(inst.paymentTransactionId)) || (p.settlementTransactionId && live.has(p.settlementTransactionId))) throw conflict("Only unpaid installments can be moved");
    await tx.update(bnplInstallments).set({ dueDate: input.dueDate }).where(eq(bnplInstallments.id, inst.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "bnpl.installment_moved", entityType: "bnpl_plan", entityId: p.id, before: { dueDate: inst.dueDate }, after: { no: inst.no, dueDate: input.dueDate }, request });
  });
  return getPlan(ctx, planId);
}

/**
 * Early settlement after the provider confirmed the payoff amount (M16-F07):
 * pays it, closes every unpaid installment. A payoff below the outstanding
 * principal books the difference as a discount (income), never hidden.
 */
export async function settleEarly(ctx: WorkspaceContext, planId: string, input: { date: string; amount?: string | null; providerConfirmed: boolean; cashAccountId?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  if (!input.providerConfirmed) throw invalid("providerConfirmed", "Confirm the payoff amount with the provider first", "confirmation_required");
  await getDb().transaction(async (tx) => {
    const p = await lockPlan(tx, ctx, planId);
    const cur = p.currency as CurrencyCode;
    const insts = await tx.select().from(bnplInstallments).where(eq(bnplInstallments.planId, p.id));
    const live = await liveTxnIds(tx, ctx.tenantId, [...insts.map((i) => i.paymentTransactionId), p.settlementTransactionId]);
    if (p.settlementTransactionId && live.has(p.settlementTransactionId)) throw conflict("This plan was already settled");
    const outstanding = insts.filter((i) => !(i.paymentTransactionId && live.has(i.paymentTransactionId))).reduce((a, i) => a + i.amountMinor, 0n);
    if (outstanding <= 0n) throw conflict("Nothing is outstanding on this plan");
    const amount = input.amount ? parseAmountMinor(input.amount, cur, "amount") : outstanding;
    if (amount > outstanding) throw invalid("amount", `Only ${dec(outstanding, cur)} is outstanding; record extra charges as fees`, "too_big");
    const acc = await cashFor(tx, ctx, p, input.cashAccountId);
    const lines: LineInput[] = [line(p.ledgerAccountId, "debit", outstanding, cur), line(acc.ledgerAccountId, "credit", amount, cur)];
    if (amount < outstanding) {
      lines.push(line((await systemLedger(tx, ctx.tenantId, "income")).id, "credit", outstanding - amount, cur, await ensureCategory(tx, ctx.tenantId, "early_settlement_discount", "income", "خصم سداد مبكر", "Early settlement discount")));
    }
    const posted = await postTransaction(tx, ctx, {
      kind: "loan_repayment",
      occurredOn: input.date,
      description: `سداد مبكر - ${p.provider}: ${p.merchant}`.slice(0, 200),
      amountMinor: amount,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { bnplPlanId: p.id, settlement: true },
      idempotencyKey: `bnpl-settle:${p.id}:${crypto.randomUUID()}`,
      lines,
    });
    await tx.update(bnplPlans).set({ settlementTransactionId: posted.transactionId, updatedAt: new Date() }).where(eq(bnplPlans.id, p.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "bnpl.settled_early", entityType: "bnpl_plan", entityId: p.id, after: { amount: dec(amount, cur), outstanding: dec(outstanding, cur), providerConfirmed: true }, request });
  });
  return getPlan(ctx, planId);
}

