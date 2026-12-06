import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { categories, ledgerAccounts, loanPayments, loans, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { accountForPosting, nextCode, parseAmountMinor, periodSummary, postTransaction, systemLedger, workspaceMoneySettings, type LineInput } from "./ledger";

/**
 * Debts and loans (M15).
 *
 * - Every loan has its own ledger account: a liability under «قروض مستحقة»
 *   for money borrowed, a receivable asset for money lent. The outstanding
 *   principal IS that account's balance, so it always reconciles (M15-F09).
 * - Borrowing is never income and lending is never an expense: the start of
 *   a loan moves cash against the loan account (M15-F01/F02).
 * - A repayment splits principal (reduces the loan account) from interest
 *   (an expense, or income when you lent) (M15-F04).
 * - Write-off of money lent is a loss (expense) against the receivable, never
 *   a cash receipt; forgiveness of money borrowed is income (M15-F12).
 * - The schedule is a forecast: unpaid installments are re-amortised from the
 *   current outstanding principal, so an extra payment shortens what is left
 *   without changing any posted payment (M15-F03/F05).
 * - Single-currency: a loan is in the workspace base currency.
 */

type Loan = typeof loans.$inferSelect;
const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());

/** Same day `n` months later, clamped to the month end (31 Jan + 1 → 28/29 Feb). */
export function addMonths(d: string, n: number) {
  const [y, m, day] = d.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.toISOString().slice(0, 7)}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** "5.5" → 550 basis points. */
export function parseRateBp(rate: string | null | undefined): number {
  const s = (rate ?? "").trim();
  if (!s) return 0;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) throw invalid("annualRate", "Enter the yearly rate as a percentage, e.g. 5.5", "invalid_rate");
  const bp = Math.round(Number(s) * 100);
  if (bp > 10000) throw invalid("annualRate", "The yearly rate cannot exceed 100%", "invalid_rate");
  return bp;
}
const rateText = (bp: number) => (bp / 100).toFixed(2);

export interface ScheduleRow {
  no: number;
  dueDate: string;
  principalMinor: bigint;
  interestMinor: bigint;
  paymentMinor: bigint;
  balanceAfterMinor: bigint;
}

/**
 * Equal monthly payments (annuity) at annual/12 per month on the remaining
 * balance; interest-free loans split the principal evenly. The last row
 * clears the balance, so rounding never leaves a remainder.
 * 1200 at 0% over 12 → twelve rows of 100 principal (M15-F03).
 */
export function amortize(principalMinor: bigint, rateBp: number, dates: { no: number; dueDate: string }[]): ScheduleRow[] {
  const n = dates.length;
  if (n === 0 || principalMinor <= 0n) return [];
  const r = rateBp / 10000 / 12;
  const level = r === 0 ? 0n : BigInt(Math.round((Number(principalMinor) * r) / (1 - (1 + r) ** -n)));
  const even = principalMinor / BigInt(n);
  let bal = principalMinor;
  return dates.map((d, i) => {
    const interest = r === 0 ? 0n : BigInt(Math.round(Number(bal) * r));
    let principal = i === n - 1 ? bal : r === 0 ? even : level - interest;
    if (principal > bal) principal = bal;
    if (principal < 0n) principal = 0n;
    bal -= principal;
    return { no: d.no, dueDate: d.dueDate, principalMinor: principal, interestMinor: interest, paymentMinor: principal + interest, balanceAfterMinor: bal };
  });
}

export type InstallmentState = "paid" | "overdue" | "due_today" | "upcoming";
export interface InstallmentView {
  no: number;
  dueDate: string;
  principal: string;
  interest: string;
  payment: string;
  paymentMinor: bigint;
  principalMinor: bigint;
  interestMinor: bigint;
  state: InstallmentState;
  paidOn: string | null;
}

export interface HistoryRow {
  id: string;
  kind: "start" | "installment" | "extra" | "writeoff";
  date: string;
  installmentNo: number | null;
  principal: string;
  interest: string;
  balanceAfter: string;
  balanceAfterMinor: bigint;
  note: string | null;
  transactionId: string | null;
}

export interface LoanView {
  id: string;
  direction: "borrowed" | "lent";
  counterparty: string;
  currency: string;
  principal: string;
  principalMinor: bigint;
  outstanding: string;
  outstandingMinor: bigint;
  annualRate: string;
  annualRateBp: number;
  termMonths: number;
  startDate: string;
  firstDueDate: string;
  cashAccountId: string | null;
  reminders: boolean;
  notes: string | null;
  state: "active" | "settled" | "written_off";
  overdueCount: number;
  oldestOverdueDays: number;
  /** Informational flags only; not a legal or credit judgement (M15-F08). */
  risk: "none" | "late" | "late_30" | "late_90";
  nextDue: { no: number; dueDate: string; payment: string; paymentMinor: bigint } | null;
  installments: InstallmentView[];
  history: HistoryRow[];
  interestPaid: string;
  writtenOff: string;
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Ledger balance of the loan account, positive = still owed (either way). */
async function outstandingOf(db: DbExecutor, l: Pick<Loan, "tenantId" | "ledgerAccountId" | "direction">) {
  const [row] = await db.execute<{ net: string }>(sql`
    select coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as net
    from journal_entry_lines l join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    where l.tenant_id = ${l.tenantId} and l.ledger_account_id = ${l.ledgerAccountId} and e.finalized_at is not null`);
  const net = BigInt(row?.net ?? "0");
  return l.direction === "lent" ? net : -net;
}

async function livePayments(db: DbExecutor, tenantId: string, loanIds: string[]) {
  if (loanIds.length === 0) return [];
  return db
    .select({ p: loanPayments })
    .from(loanPayments)
    .innerJoin(transactions, and(eq(transactions.id, loanPayments.transactionId), eq(transactions.tenantId, loanPayments.tenantId)))
    .where(and(eq(loanPayments.tenantId, tenantId), inArray(loanPayments.loanId, loanIds), inArray(transactions.status, ["posted", "reconciled"])))
    .orderBy(asc(loanPayments.paidOn), asc(loanPayments.createdAt))
    .then((rows) => rows.map((r) => r.p));
}

type Payment = typeof loanPayments.$inferSelect;

/** Builds the full view of one loan: forecast, states, aging and reconciled history. */
export function buildLoanView(l: Loan, outstandingMinor: bigint, payments: Payment[], today: string): LoanView {
  const paid = new Map(payments.filter((p) => p.kind === "installment").map((p) => [p.installmentNo!, p]));
  const allDates = Array.from({ length: l.termMonths }, (_, i) => ({ no: i + 1, dueDate: addMonths(l.firstDueDate, i) }));
  let unpaid = outstandingMinor > 0n ? allDates.filter((d) => !paid.has(d.no)) : [];
  if (outstandingMinor > 0n && unpaid.length === 0) {
    // Every installment is marked paid but principal remains (smaller payments than planned): one more.
    unpaid = [{ no: l.termMonths + 1, dueDate: addMonths(l.firstDueDate, l.termMonths) }];
  }
  const forecast = amortize(outstandingMinor, l.annualRateBp, unpaid);
  const cur = l.currency;
  const installments: InstallmentView[] = [];
  for (const d of allDates) {
    const p = paid.get(d.no);
    if (p) {
      installments.push({ no: d.no, dueDate: d.dueDate, principal: dec(p.principalMinor, cur), interest: dec(p.interestMinor, cur), payment: dec(p.principalMinor + p.interestMinor, cur), principalMinor: p.principalMinor, interestMinor: p.interestMinor, paymentMinor: p.principalMinor + p.interestMinor, state: "paid", paidOn: p.paidOn });
    }
  }
  for (const f of forecast) {
    const state: InstallmentState = f.dueDate < today ? "overdue" : f.dueDate === today ? "due_today" : "upcoming";
    installments.push({ no: f.no, dueDate: f.dueDate, principal: dec(f.principalMinor, cur), interest: dec(f.interestMinor, cur), payment: dec(f.paymentMinor, cur), principalMinor: f.principalMinor, interestMinor: f.interestMinor, paymentMinor: f.paymentMinor, state, paidOn: null });
  }
  installments.sort((a, b) => a.no - b.no);
  const overdue = installments.filter((i) => i.state === "overdue");
  const oldestOverdueDays = overdue.length ? daysBetween(overdue[0].dueDate, today) : 0;
  const hasWriteoff = payments.some((p) => p.kind === "writeoff");
  const state: LoanView["state"] = outstandingMinor > 0n ? "active" : hasWriteoff ? "written_off" : "settled";
  const next = forecast[0];

  let bal = l.principalMinor;
  const history: HistoryRow[] = [
    { id: `${l.id}:start`, kind: "start", date: l.startDate, installmentNo: null, principal: dec(l.principalMinor, cur), interest: dec(0n, cur), balanceAfter: dec(bal, cur), balanceAfterMinor: bal, note: l.notes, transactionId: l.disbursementTransactionId },
  ];
  let interestPaid = 0n;
  let writtenOff = 0n;
  for (const p of payments) {
    bal -= p.principalMinor;
    interestPaid += p.interestMinor;
    if (p.kind === "writeoff") writtenOff += p.principalMinor;
    history.push({ id: p.id, kind: p.kind, date: p.paidOn, installmentNo: p.installmentNo, principal: dec(p.principalMinor, cur), interest: dec(p.interestMinor, cur), balanceAfter: dec(bal, cur), balanceAfterMinor: bal, note: p.note, transactionId: p.transactionId });
  }

  return {
    id: l.id,
    direction: l.direction,
    counterparty: l.counterparty,
    currency: cur,
    principal: dec(l.principalMinor, cur),
    principalMinor: l.principalMinor,
    outstanding: dec(outstandingMinor, cur),
    outstandingMinor,
    annualRate: rateText(l.annualRateBp),
    annualRateBp: l.annualRateBp,
    termMonths: l.termMonths,
    startDate: l.startDate,
    firstDueDate: l.firstDueDate,
    cashAccountId: l.cashAccountId,
    reminders: l.reminders,
    notes: l.notes,
    state,
    overdueCount: overdue.length,
    oldestOverdueDays,
    risk: state !== "active" || overdue.length === 0 ? "none" : oldestOverdueDays > 90 ? "late_90" : oldestOverdueDays > 30 ? "late_30" : "late",
    nextDue: next && state === "active" ? { no: next.no, dueDate: next.dueDate, payment: dec(next.paymentMinor, cur), paymentMinor: next.paymentMinor } : null,
    installments,
    history,
    interestPaid: dec(interestPaid, cur),
    writtenOff: dec(writtenOff, cur),
  };
}

// --------------------------------------------------------------------- reads

export async function listLoans(ctx: WorkspaceContext, db: DbExecutor = getDb()): Promise<LoanView[]> {
  assertPermission(ctx, "reports:read");
  const { timezone } = await workspaceMoneySettings(ctx, db);
  const today = todayIn(timezone);
  const rows = await db.select().from(loans).where(eq(loans.tenantId, ctx.tenantId)).orderBy(asc(loans.createdAt));
  const pays = await livePayments(db, ctx.tenantId, rows.map((r) => r.id));
  const out: LoanView[] = [];
  for (const l of rows) out.push(buildLoanView(l, await outstandingOf(db, l), pays.filter((p) => p.loanId === l.id), today));
  return out;
}

export async function getLoan(ctx: WorkspaceContext, id: string) {
  const v = (await listLoans(ctx)).find((l) => l.id === id);
  if (!v) throw notFound("Loan not found");
  return v;
}

/** Unpaid installments due in [from, to] on active loans with reminders on (M15-F07). Paid ones never appear. */
export async function dueInstallmentsBetween(ctx: WorkspaceContext, from: string, to: string, opts: { all?: boolean } = {}) {
  const out: { loanId: string; counterparty: string; direction: "borrowed" | "lent"; no: number; dueDate: string; payment: string; currency: string }[] = [];
  for (const l of await listLoans(ctx)) {
    if ((!l.reminders && !opts.all) || l.state !== "active") continue;
    for (const i of l.installments) {
      if (i.state === "paid" || i.dueDate < from || i.dueDate > to) continue;
      out.push({ loanId: l.id, counterparty: l.counterparty, direction: l.direction, no: i.no, dueDate: i.dueDate, payment: i.payment, currency: l.currency });
    }
  }
  return out;
}

// -------------------------------------------------------------------- writes

export async function ensureCategory(tx: DbExecutor, tenantId: string, key: string, kind: "income" | "expense", nameAr: string, nameEn: string) {
  await tx.insert(categories).values({ tenantId, kind, nameAr, nameEn, systemKey: key, sortOrder: 900 }).onConflictDoNothing();
  const [c] = await tx.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, tenantId), eq(categories.systemKey, key)));
  return c.id;
}

const CATS = {
  interestExpense: ["loan_interest", "expense", "فوائد القروض", "Loan interest"],
  interestIncome: ["loan_interest_income", "income", "فوائد قروض ممنوحة", "Interest received on loans"],
  badDebt: ["bad_debt", "expense", "ديون معدومة", "Bad debt written off"],
  forgiven: ["debt_forgiven", "income", "ديون مُعفاة", "Debt forgiven"],
} as const;
const cat = (tx: DbExecutor, tenantId: string, c: (typeof CATS)[keyof typeof CATS]) => ensureCategory(tx, tenantId, c[0], c[1], c[2], c[3]);

export const line = (ledgerAccountId: string, direction: "debit" | "credit", amountMinor: bigint, currency: string, categoryId?: string): LineInput => ({
  ledgerAccountId,
  direction,
  amountMinor,
  currency,
  functionalMinor: amountMinor,
  snapshotId: null,
  categoryId: categoryId ?? null,
});

export interface CreateLoanInput {
  direction: "borrowed" | "lent";
  counterparty: string;
  amount: string;
  currency: string;
  annualRate?: string | null;
  termMonths: number;
  startDate: string;
  firstDueDate?: string | null;
  /** The account the money came into (borrowed) or left from (lent). Omit for a loan that already existed before you started using ثراء. */
  cashAccountId?: string | null;
  reminders?: boolean;
  notes?: string | null;
}

export async function createLoan(ctx: WorkspaceContext, input: CreateLoanInput, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  assertPermission(ctx, "transactions:post");
  const id = await getDb().transaction(async (tx) => {
    const { base } = await workspaceMoneySettings(ctx, tx);
    if (input.currency !== base) throw invalid("currency", `Loans are recorded in the workspace currency (${base})`, "currency_mismatch");
    const amountMinor = parseAmountMinor(input.amount, base, "amount");
    const rateBp = parseRateBp(input.annualRate);
    const firstDueDate = input.firstDueDate || addMonths(input.startDate, 1);
    if (firstDueDate < input.startDate) throw invalid("firstDueDate", "The first installment cannot be before the start date", "invalid_date");
    const borrowed = input.direction === "borrowed";
    const parent = borrowed
      ? await systemLedger(tx, ctx.tenantId, "loan_principal")
      : (await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, ctx.tenantId), eq(ledgerAccounts.code, "1000"))))[0];
    if (!parent) throw new Error("assets ledger root missing");
    const code = await nextCode(tx, ctx.tenantId, borrowed ? "22" : "17");
    const name = input.counterparty.trim();
    const [la] = await tx
      .insert(ledgerAccounts)
      .values({
        tenantId: ctx.tenantId,
        code,
        nameAr: borrowed ? `قرض من ${name}` : `سلفة لـ${name}`,
        nameEn: borrowed ? `Loan from ${name}` : `Loan to ${name}`,
        accountClass: borrowed ? "liability" : "asset",
        parentId: parent.id,
        currency: base,
      })
      .returning({ id: ledgerAccounts.id });

    // Borrowed: DR cash / CR loan liability. Lent: DR loan receivable / CR cash. Never income or expense.
    let counter: string;
    if (input.cashAccountId) {
      const acc = await accountForPosting(tx, ctx, input.cashAccountId, "cashAccountId");
      if (acc.currency !== base) throw invalid("cashAccountId", `Choose a ${base} account`, "currency_mismatch");
      counter = acc.ledgerAccountId;
    } else {
      counter = (await systemLedger(tx, ctx.tenantId, "opening_balance_equity")).id;
    }
    const posted = await postTransaction(tx, ctx, {
      kind: input.cashAccountId ? "loan_disbursement" : "opening_balance",
      occurredOn: input.startDate,
      description: borrowed ? `قرض من ${name}` : `سلفة لـ${name}`,
      amountMinor,
      currency: base,
      sourceType: input.cashAccountId ? "manual" : "opening_balance",
      sourceMeta: { loan: true },
      idempotencyKey: `loan-start:${la.id}`,
      lines: borrowed ? [line(counter, "debit", amountMinor, base), line(la.id, "credit", amountMinor, base)] : [line(la.id, "debit", amountMinor, base), line(counter, "credit", amountMinor, base)],
    });
    const [loan] = await tx
      .insert(loans)
      .values({
        tenantId: ctx.tenantId,
        direction: input.direction,
        counterparty: name,
        principalMinor: amountMinor,
        currency: base,
        annualRateBp: rateBp,
        termMonths: input.termMonths,
        startDate: input.startDate,
        firstDueDate,
        ledgerAccountId: la.id,
        cashAccountId: input.cashAccountId || null,
        disbursementTransactionId: posted.transactionId,
        reminders: input.reminders ?? true,
        notes: input.notes?.trim() || null,
        createdByUserId: ctx.userId,
      })
      .returning({ id: loans.id });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "loan.created", entityType: "loan", entityId: loan.id, after: { direction: input.direction, amount: input.amount, rateBp, termMonths: input.termMonths }, request });
    return loan.id;
  });
  return getLoan(ctx, id);
}

async function lockLoan(tx: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [l] = await tx.select().from(loans).where(and(eq(loans.id, id), eq(loans.tenantId, ctx.tenantId))).for("update");
  if (!l) throw notFound("Loan not found");
  return l;
}

export interface PaymentInput {
  date: string;
  /** Pay this installment (its forecast principal + interest unless given). */
  installmentNo?: number | null;
  /** Partial or early payment: all principal unless principal/interest are given. */
  amount?: string | null;
  principal?: string | null;
  interest?: string | null;
  cashAccountId?: string | null;
  note?: string | null;
}

/** Records a repayment (borrowed) or a collection (lent) with a principal / interest split (M15-F04/F05). */
export async function recordLoanPayment(ctx: WorkspaceContext, loanId: string, input: PaymentInput, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const l = await lockLoan(tx, ctx, loanId);
    const cur = l.currency as CurrencyCode;
    const outstanding = await outstandingOf(tx, l);
    if (outstanding <= 0n) throw conflict("This loan is already settled");
    const pays = await livePayments(tx, ctx.tenantId, [l.id]);
    const view = buildLoanView(l, outstanding, pays, input.date);
    let principal: bigint;
    let interest: bigint;
    let kind: "installment" | "extra";
    if (input.installmentNo) {
      const inst = view.installments.find((i) => i.no === input.installmentNo);
      if (!inst) throw invalid("installmentNo", "No such installment", "not_found");
      if (inst.state === "paid") throw conflict("This installment is already paid");
      kind = "installment";
      principal = input.principal ? parseAmountMinor(input.principal, cur, "principal") : inst.principalMinor;
      interest = input.interest != null && input.interest !== "" ? parseAmountMinor(input.interest, cur, "interest") : input.principal ? 0n : inst.interestMinor;
    } else {
      kind = "extra";
      if (input.principal || input.interest) {
        principal = input.principal ? parseAmountMinor(input.principal, cur, "principal") : 0n;
        interest = input.interest ? parseAmountMinor(input.interest, cur, "interest") : 0n;
      } else {
        if (!input.amount) throw invalid("amount", "Enter the amount", "missing");
        principal = parseAmountMinor(input.amount, cur, "amount");
        interest = 0n;
      }
    }
    if (principal + interest <= 0n) throw invalid("amount", "The payment must be more than zero", "too_small");
    if (principal > outstanding) throw invalid("principal", `Only ${dec(outstanding, cur)} is outstanding`, "too_big");
    const cashId = input.cashAccountId || l.cashAccountId;
    if (!cashId) throw invalid("cashAccountId", "Choose the account the payment goes through", "missing");
    const acc = await accountForPosting(tx, ctx, cashId, "cashAccountId");
    if (acc.currency !== cur) throw invalid("cashAccountId", `Choose a ${cur} account`, "currency_mismatch");
    const total = principal + interest;
    const lines: LineInput[] = [];
    if (l.direction === "borrowed") {
      // DR loan liability (principal) + DR interest expense / CR cash.
      if (principal > 0n) lines.push(line(l.ledgerAccountId, "debit", principal, cur));
      if (interest > 0n) lines.push(line((await systemLedger(tx, ctx.tenantId, "expense")).id, "debit", interest, cur, await cat(tx, ctx.tenantId, CATS.interestExpense)));
      lines.push(line(acc.ledgerAccountId, "credit", total, cur));
    } else {
      // DR cash / CR loan receivable (principal) + CR interest income.
      lines.push(line(acc.ledgerAccountId, "debit", total, cur));
      if (principal > 0n) lines.push(line(l.ledgerAccountId, "credit", principal, cur));
      if (interest > 0n) lines.push(line((await systemLedger(tx, ctx.tenantId, "income")).id, "credit", interest, cur, await cat(tx, ctx.tenantId, CATS.interestIncome)));
    }
    const label = l.direction === "borrowed" ? `سداد قرض ${l.counterparty}` : `تحصيل سلفة ${l.counterparty}`;
    const posted = await postTransaction(tx, ctx, {
      kind: "loan_repayment",
      occurredOn: input.date,
      description: kind === "installment" ? `${label} - قسط ${input.installmentNo}` : `${label} - دفعة إضافية`,
      amountMinor: total,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { loanId: l.id, installmentNo: input.installmentNo ?? null },
      idempotencyKey: `loan-pay:${l.id}:${crypto.randomUUID()}`,
      lines,
    });
    await tx.insert(loanPayments).values({
      tenantId: ctx.tenantId,
      loanId: l.id,
      kind,
      installmentNo: kind === "installment" ? input.installmentNo! : null,
      paidOn: input.date,
      principalMinor: principal,
      interestMinor: interest,
      transactionId: posted.transactionId,
      note: input.note?.trim() || null,
      createdByUserId: ctx.userId,
    });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "loan.payment_recorded", entityType: "loan", entityId: l.id, after: { kind, installmentNo: input.installmentNo ?? null, principal: dec(principal, cur), interest: dec(interest, cur) }, request });
  });
  return getLoan(ctx, loanId);
}

/**
 * Write-off of money lent (a loss, never a cash receipt) or forgiveness of
 * money borrowed (income). Needs a reason; audited (M15-F12).
 */
export async function writeOffLoan(ctx: WorkspaceContext, loanId: string, input: { date: string; amount?: string | null; reason: string }, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const l = await lockLoan(tx, ctx, loanId);
    const cur = l.currency as CurrencyCode;
    const outstanding = await outstandingOf(tx, l);
    if (outstanding <= 0n) throw conflict("Nothing is outstanding on this loan");
    const amount = input.amount ? parseAmountMinor(input.amount, cur, "amount") : outstanding;
    if (amount > outstanding) throw invalid("amount", `Only ${dec(outstanding, cur)} is outstanding`, "too_big");
    const lines =
      l.direction === "lent"
        ? [line((await systemLedger(tx, ctx.tenantId, "expense")).id, "debit", amount, cur, await cat(tx, ctx.tenantId, CATS.badDebt)), line(l.ledgerAccountId, "credit", amount, cur)]
        : [line(l.ledgerAccountId, "debit", amount, cur), line((await systemLedger(tx, ctx.tenantId, "income")).id, "credit", amount, cur, await cat(tx, ctx.tenantId, CATS.forgiven))];
    const posted = await postTransaction(tx, ctx, {
      kind: "adjustment",
      occurredOn: input.date,
      description: l.direction === "lent" ? `شطب سلفة ${l.counterparty}` : `إعفاء من قرض ${l.counterparty}`,
      amountMinor: amount,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { loanId: l.id, writeoff: true },
      idempotencyKey: `loan-writeoff:${l.id}:${crypto.randomUUID()}`,
      lines,
    });
    await tx.insert(loanPayments).values({ tenantId: ctx.tenantId, loanId: l.id, kind: "writeoff", paidOn: input.date, principalMinor: amount, interestMinor: 0n, transactionId: posted.transactionId, note: input.reason.trim(), createdByUserId: ctx.userId });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "loan.written_off", entityType: "loan", entityId: l.id, after: { amount: dec(amount, cur), reason: input.reason.trim() }, request });
  });
  return getLoan(ctx, loanId);
}

export async function setLoanReminders(ctx: WorkspaceContext, loanId: string, reminders: boolean) {
  assertPermission(ctx, "accounts:write");
  const r = await getDb().update(loans).set({ reminders, updatedAt: new Date() }).where(and(eq(loans.id, loanId), eq(loans.tenantId, ctx.tenantId))).returning({ id: loans.id });
  if (r.length === 0) throw notFound("Loan not found");
  return getLoan(ctx, loanId);
}

// ------------------------------------------------------------ payoff (F06)

export interface PayoffPlan {
  strategy: "snowball" | "avalanche";
  months: number;
  payoffDate: string;
  totalInterest: string;
  order: { loanId: string; counterparty: string; month: number; payoffDate: string }[];
}

/**
 * Pure simulation. Each month: interest at annual/12 on the remaining
 * balance, minimum payments on every loan, then everything left over in the
 * budget goes to one target loan: smallest balance first (snowball) or
 * highest rate first (avalanche). Paid-off minimums roll into the target.
 */
export function simulatePayoff(debts: { id: string; name: string; balanceMinor: bigint; rateBp: number; minMinor: bigint }[], budgetMinor: bigint, strategy: "snowball" | "avalanche", start: string) {
  const bal = new Map(debts.map((d) => [d.id, d.balanceMinor]));
  const done = new Map<string, number>();
  let interestTotal = 0n;
  let month = 0;
  while ([...bal.values()].some((b) => b > 0n) && month < 600) {
    month++;
    for (const d of debts) {
      const b = bal.get(d.id)!;
      if (b <= 0n) continue;
      const i = BigInt(Math.round((Number(b) * d.rateBp) / 10000 / 12));
      interestTotal += i;
      bal.set(d.id, b + i);
    }
    let left = budgetMinor;
    for (const d of debts) {
      const b = bal.get(d.id)!;
      if (b <= 0n) continue;
      const pay = d.minMinor < b ? d.minMinor : b;
      bal.set(d.id, b - pay);
      left -= pay;
    }
    const targets = debts
      .filter((d) => bal.get(d.id)! > 0n)
      .sort((a, b) => (strategy === "snowball" ? Number(bal.get(a.id)! - bal.get(b.id)!) || b.rateBp - a.rateBp : b.rateBp - a.rateBp || Number(bal.get(a.id)! - bal.get(b.id)!)));
    for (const d of targets) {
      if (left <= 0n) break;
      const b = bal.get(d.id)!;
      const pay = left < b ? left : b;
      bal.set(d.id, b - pay);
      left -= pay;
    }
    for (const d of debts) if (bal.get(d.id)! <= 0n && !done.has(d.id)) done.set(d.id, month);
  }
  return {
    months: month,
    payoffDate: addMonths(start, month),
    interestMinor: interestTotal,
    order: debts
      .map((d) => ({ loanId: d.id, counterparty: d.name, month: done.get(d.id) ?? month, payoffDate: addMonths(start, done.get(d.id) ?? month) }))
      .sort((a, b) => a.month - b.month),
  };
}

export async function comparePayoff(ctx: WorkspaceContext, input: { monthlyBudget: string }) {
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const active = (await listLoans(ctx)).filter((l) => l.direction === "borrowed" && l.state === "active");
  if (active.length === 0) throw conflict("No active borrowed loans to compare");
  const debts = active.map((l) => ({ id: l.id, name: l.counterparty, balanceMinor: l.outstandingMinor, rateBp: l.annualRateBp, minMinor: l.nextDue?.paymentMinor ?? l.outstandingMinor }));
  const minimum = debts.reduce((a, d) => a + d.minMinor, 0n);
  const budget = parseAmountMinor(input.monthlyBudget, base as CurrencyCode, "monthlyBudget");
  if (budget < minimum) throw invalid("monthlyBudget", `The monthly budget must cover the minimum payments (${dec(minimum, base)})`, "too_small");
  const plans: PayoffPlan[] = (["snowball", "avalanche"] as const).map((s) => {
    const r = simulatePayoff(debts, budget, s, today);
    return { strategy: s, months: r.months, payoffDate: r.payoffDate, totalInterest: dec(r.interestMinor, base), order: r.order };
  });
  return {
    currency: base,
    monthlyBudget: dec(budget, base),
    minimumPayments: dec(minimum, base),
    startingBalances: debts.map((d) => ({ loanId: d.id, counterparty: d.name, balance: dec(d.balanceMinor, base), annualRate: rateText(d.rateBp), minimum: dec(d.minMinor, base) })),
    assumptions: [
      "الأرصدة الابتدائية = المتبقي من أصل كل قرض اليوم حسب الدفتر",
      "النسب السنوية ثابتة، والفائدة شهرية = النسبة السنوية ÷ 12 على الرصيد المتبقي",
      "الميزانية الشهرية ثابتة؛ الحد الأدنى = القسط القادم من جدول كل قرض",
      "تقدير للمقارنة فقط وليس عرضًا من جهة التمويل",
    ],
    plans,
  };
}

// ------------------------------------------------------------- burden (F11)

/** Debt-to-income metrics with formula and scope; zero income gives N/A (null), never infinity. */
export async function debtMetrics(ctx: WorkspaceContext) {
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  const to = addDays(firstOfMonth, -1);
  const from = addMonths(firstOfMonth, -3);
  const s = await periodSummary(ctx, from, to);
  const monthlyIncome = s.incomeMinor / 3n;
  const borrowed = (await listLoans(ctx)).filter((l) => l.direction === "borrowed" && l.state === "active");
  const monthlyPayments = borrowed.reduce((a, l) => a + (l.nextDue?.paymentMinor ?? 0n), 0n);
  const totalDebt = borrowed.reduce((a, l) => a + l.outstandingMinor, 0n);
  const pct = (num: bigint, den: bigint) => (den <= 0n ? null : (Number((num * 10000n) / den) / 100).toFixed(2));
  return {
    currency: base,
    scope: { from, to, note: "هذه المساحة فقط، دخل مرحّل فقط، متوسط آخر 3 أشهر كاملة" },
    averageMonthlyIncome: dec(monthlyIncome, base),
    monthlyDebtPayments: dec(monthlyPayments, base),
    totalDebt: dec(totalDebt, base),
    paymentToIncome: pct(monthlyPayments, monthlyIncome),
    debtToAnnualIncome: pct(totalDebt, monthlyIncome * 12n),
    formulas: {
      paymentToIncome: "الأقساط الشهرية القادمة للقروض ÷ متوسط الدخل الشهري × 100",
      debtToAnnualIncome: "إجمالي المتبقي من القروض ÷ (متوسط الدخل الشهري × 12) × 100",
    },
  };
}
