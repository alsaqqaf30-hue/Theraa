import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { cardCharges, cardProfiles, cardRewards, cardStatements, categories, financialAccounts } from "../db/schema";
import { notFound, validationFailed } from "../errors";
import { createAccount, listAccounts, parseAmountMinor, postTransaction, systemLedger, workspaceMoneySettings, type LineInput } from "./ledger";
import { createTransfer } from "./ledger-ops";
import { ensureCategory, line } from "./loans";

/**
 * Credit cards (M17).
 *
 * - A card is a liability account: purchases on it are expenses that raise
 *   the card balance and leave bank cash alone until you repay (M17-F04,
 *   which the normal expense entry already does).
 * - A repayment is a transfer bank → card: it lowers the liability and is
 *   never a second expense (M17-F05).
 * - Statements are what the bank printed (balance, minimum, dates); payment
 *   progress is computed from the real transfers into the card after the
 *   statement closed (M17-F03/F06). A fully paid statement stops its
 *   reminder (M17-F09).
 * - Interest and fees are separate expenses that raise the card balance
 *   (M17-F07). Points are a count, never money (M17-F10).
 * - Only the last four digits of a card number are stored.
 */

const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const max0 = (x: bigint) => (x > 0n ? x : 0n);

export interface StatementView {
  id: string;
  closeDate: string;
  dueDate: string;
  statementBalance: string;
  minimumDue: string;
  paid: string;
  paidMinor: bigint;
  /** Still needed to reach the minimum / the full statement balance. */
  minimumRemaining: string;
  fullRemaining: string;
  fullRemainingMinor: bigint;
  status: "paid_full" | "minimum_met" | "due" | "overdue";
}

export interface CardView {
  id: string;
  name: string;
  currency: string;
  issuer: string | null;
  masked: string | null;
  limit: string | null;
  outstanding: string;
  outstandingMinor: bigint;
  available: string | null;
  /** Used ÷ limit × 100; null when the limit is unknown. */
  utilization: string | null;
  statementDay: number | null;
  dueDays: number | null;
  /** Card charges since the latest statement closed (not part of what is due). */
  currentSpending: string;
  statement: StatementView | null;
  points: number;
  cashback: string;
}

/** Sums on the card's ledger account after `after` (exclusive): charges = credits, payments = transfers in. */
async function cardFlows(db: DbExecutor, tenantId: string, accountId: string, after: string) {
  const [r] = await db.execute<{ charges: string; payments: string }>(sql`
    select
      coalesce(sum(case when l.direction = 'credit' and t.kind <> 'opening_balance' then l.amount_minor else 0 end), 0)::text as charges,
      coalesce(sum(case when l.direction = 'debit' and t.kind = 'transfer' then l.amount_minor else 0 end), 0)::text as payments
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    join financial_accounts fa on fa.ledger_account_id = l.ledger_account_id and fa.tenant_id = l.tenant_id
    where l.tenant_id = ${tenantId} and fa.id = ${accountId} and e.finalized_at is not null and e.status = 'posted'
      and e.reversal_of_entry_id is null and t.status in ('posted', 'reconciled') and e.entry_date > ${after}`);
  return { charges: BigInt(r?.charges ?? "0"), payments: BigInt(r?.payments ?? "0") };
}

export function statementStatus(s: { statementBalanceMinor: bigint; minimumDueMinor: bigint; dueDate: string }, paid: bigint, today: string): StatementView["status"] {
  if (paid >= s.statementBalanceMinor) return "paid_full";
  if (paid >= s.minimumDueMinor) return "minimum_met";
  return s.dueDate < today ? "overdue" : "due";
}

export async function listCards(ctx: WorkspaceContext, db: DbExecutor = getDb()): Promise<CardView[]> {
  assertPermission(ctx, "reports:read");
  const today = todayIn((await workspaceMoneySettings(ctx, db)).timezone);
  const cards = (await listAccounts(ctx, db)).filter((a) => a.kind === "credit_card");
  const out: CardView[] = [];
  for (const c of cards) {
    const cur = c.currency;
    const [p] = await db.select().from(cardProfiles).where(and(eq(cardProfiles.tenantId, ctx.tenantId), eq(cardProfiles.accountId, c.id)));
    const [s] = await db.select().from(cardStatements).where(and(eq(cardStatements.tenantId, ctx.tenantId), eq(cardStatements.accountId, c.id))).orderBy(desc(cardStatements.closeDate)).limit(1);
    const outstanding = c.balanceMinor ?? 0n;
    const limit = p?.limitMinor ?? null;
    let statement: StatementView | null = null;
    let current = 0n;
    if (s) {
      const f = await cardFlows(db, ctx.tenantId, c.id, s.closeDate);
      current = f.charges;
      const paid = f.payments;
      statement = {
        id: s.id,
        closeDate: s.closeDate,
        dueDate: s.dueDate,
        statementBalance: dec(s.statementBalanceMinor, cur),
        minimumDue: dec(s.minimumDueMinor, cur),
        paid: dec(paid, cur),
        paidMinor: paid,
        minimumRemaining: dec(max0(s.minimumDueMinor - paid), cur),
        fullRemaining: dec(max0(s.statementBalanceMinor - paid), cur),
        fullRemainingMinor: max0(s.statementBalanceMinor - paid),
        status: statementStatus(s, paid, today),
      };
    }
    const rewards = await db
      .select({ kind: cardRewards.kind, total: sql<string>`sum(${cardRewards.amount})::text` })
      .from(cardRewards)
      .where(and(eq(cardRewards.tenantId, ctx.tenantId), eq(cardRewards.accountId, c.id)))
      .groupBy(cardRewards.kind);
    out.push({
      id: c.id,
      name: c.name,
      currency: cur,
      issuer: p?.issuer ?? null,
      masked: p?.last4 ? `•••• ${p.last4}` : null,
      limit: limit === null ? null : dec(limit, cur),
      outstanding: dec(outstanding, cur),
      outstandingMinor: outstanding,
      available: limit === null ? null : dec(limit - outstanding, cur),
      utilization: limit === null ? null : (Number((outstanding * 10000n) / limit) / 100).toFixed(2),
      statementDay: p?.statementDay ?? null,
      dueDays: p?.dueDays ?? null,
      currentSpending: dec(current, cur),
      statement,
      points: Number(rewards.find((r) => r.kind === "points")?.total ?? 0),
      cashback: dec(BigInt(rewards.find((r) => r.kind === "cashback")?.total ?? "0"), cur),
    });
  }
  return out;
}

export async function getCard(ctx: WorkspaceContext, id: string) {
  const c = (await listCards(ctx)).find((x) => x.id === id);
  if (!c) throw notFound("Card not found");
  return c;
}

/** Overall utilization across cards that have a known limit (M17-F08). */
export async function cardsSummary(ctx: WorkspaceContext) {
  const cards = await listCards(ctx);
  const { base } = await workspaceMoneySettings(ctx);
  const known = cards.filter((c) => c.limit !== null && c.currency === base);
  const used = known.reduce((a, c) => a + c.outstandingMinor, 0n);
  const limit = known.reduce((a, c) => a + parseAmountMinor(c.limit!, base as CurrencyCode), 0n);
  return {
    currency: base,
    cards,
    overall: {
      used: dec(used, base),
      limit: limit > 0n ? dec(limit, base) : null,
      utilization: limit > 0n ? (Number((used * 10000n) / limit) / 100).toFixed(2) : null,
      formula: "المستخدم ÷ الحد الائتماني × 100 (البطاقات المعروف حدّها فقط)",
      excluded: cards.filter((c) => c.limit === null || c.currency !== base).map((c) => c.name),
    },
  };
}

/** Statements with an unpaid balance due in [from, to] (M17-F09). Fully paid ones never appear. */
export async function cardStatementsDue(ctx: WorkspaceContext, from: string, to: string) {
  return (await listCards(ctx))
    .filter((c) => c.statement && c.statement.fullRemainingMinor > 0n && c.statement.dueDate >= from && c.statement.dueDate <= to)
    .map((c) => ({ cardId: c.id, name: c.name, statementId: c.statement!.id, dueDate: c.statement!.dueDate, minimumRemaining: c.statement!.minimumRemaining, fullRemaining: c.statement!.fullRemaining, currency: c.currency }));
}

// -------------------------------------------------------------------- writes

async function cardAccount(db: DbExecutor, ctx: WorkspaceContext, accountId: string) {
  const [a] = await db
    .select({ id: financialAccounts.id, kind: financialAccounts.kind, currency: financialAccounts.currency, ledgerAccountId: financialAccounts.ledgerAccountId, archivedAt: financialAccounts.archivedAt })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.id, accountId), eq(financialAccounts.tenantId, ctx.tenantId)));
  if (!a || a.archivedAt) throw notFound("Card not found");
  if (a.kind !== "credit_card") throw invalid("accountId", "This account is not a credit card", "not_a_card");
  return a;
}

export interface CardProfileInput {
  issuer?: string | null;
  last4?: string | null;
  limit?: string | null;
  statementDay?: number | null;
  dueDays?: number | null;
}

function cleanLast4(v: string | null | undefined) {
  const s = (v ?? "").replace(/\D/g, "");
  if (!s) return null;
  if (s.length < 4) throw invalid("last4", "Enter the last four digits", "invalid");
  return s.slice(-4); // never store more than the last four
}

export async function saveCardProfile(ctx: WorkspaceContext, accountId: string, input: CardProfileInput, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  const db = getDb();
  const a = await cardAccount(db, ctx, accountId);
  const values = {
    issuer: input.issuer?.trim() || null,
    last4: cleanLast4(input.last4),
    limitMinor: input.limit ? parseAmountMinor(input.limit, a.currency as CurrencyCode, "limit") : null,
    statementDay: input.statementDay ?? null,
    dueDays: input.dueDays ?? null,
    updatedAt: new Date(),
  };
  await db.transaction(async (tx) => {
    await tx.insert(cardProfiles).values({ tenantId: ctx.tenantId, accountId, ...values }).onConflictDoUpdate({ target: [cardProfiles.tenantId, cardProfiles.accountId], set: values });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "card.profile_saved", entityType: "financial_account", entityId: accountId, after: { issuer: values.issuer, last4: values.last4, limit: input.limit ?? null }, request });
  });
  return getCard(ctx, accountId);
}

/** New card = a liability account (opening balance against equity, never cash) + its profile (M17-F01). */
export async function createCard(ctx: WorkspaceContext, input: CardProfileInput & { name: string; currency: string; openingBalance?: string | null }, request?: RequestMeta) {
  const acc = await createAccount(ctx, { name: input.name, kind: "credit_card", currency: input.currency, openingBalance: input.openingBalance ?? undefined }, request);
  return saveCardProfile(ctx, acc.id, input, request);
}

export async function addStatement(ctx: WorkspaceContext, accountId: string, input: { closeDate: string; dueDate?: string | null; statementBalance: string; minimumDue: string }, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  const db = getDb();
  const a = await cardAccount(db, ctx, accountId);
  const cur = a.currency as CurrencyCode;
  const [p] = await db.select().from(cardProfiles).where(and(eq(cardProfiles.tenantId, ctx.tenantId), eq(cardProfiles.accountId, accountId)));
  const dueDate = input.dueDate || addDays(input.closeDate, p?.dueDays ?? 25);
  if (dueDate < input.closeDate) throw invalid("dueDate", "The due date cannot be before the statement date", "invalid_date");
  const bal = parseAmountMinor(input.statementBalance, cur, "statementBalance");
  const min = parseAmountMinor(input.minimumDue, cur, "minimumDue");
  if (min > bal) throw invalid("minimumDue", "The minimum cannot be more than the statement balance", "too_big");
  await db.transaction(async (tx) => {
    await tx
      .insert(cardStatements)
      .values({ tenantId: ctx.tenantId, accountId, closeDate: input.closeDate, dueDate, statementBalanceMinor: bal, minimumDueMinor: min, createdByUserId: ctx.userId })
      .onConflictDoUpdate({ target: [cardStatements.accountId, cardStatements.closeDate], set: { dueDate, statementBalanceMinor: bal, minimumDueMinor: min } });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "card.statement_saved", entityType: "financial_account", entityId: accountId, after: { closeDate: input.closeDate, dueDate, statementBalance: input.statementBalance, minimumDue: input.minimumDue }, request });
  });
  return getCard(ctx, accountId);
}

/** Repayment = transfer bank → card (M17-F05). */
export async function payCard(ctx: WorkspaceContext, accountId: string, input: { fromAccountId: string; amount: string; date: string }, request?: RequestMeta) {
  await cardAccount(getDb(), ctx, accountId);
  await createTransfer(ctx, { fromAccountId: input.fromAccountId, toAccountId: accountId, amount: input.amount, date: input.date, description: "سداد بطاقة ائتمانية", eventKey: `card-pay:${accountId}:${crypto.randomUUID()}` }, request);
  return getCard(ctx, accountId);
}

const CHARGE_CATS = {
  interest: ["card_interest", "فوائد البطاقة", "Card interest"],
  annual_fee: ["card_fees", "رسوم البطاقة", "Card fees"],
  other_fee: ["card_fees", "رسوم البطاقة", "Card fees"],
} as const;

/** Interest or a fee: DR expense (its own category) / CR card (M17-F07). */
export async function addCardCharge(ctx: WorkspaceContext, accountId: string, input: { kind: "interest" | "annual_fee" | "other_fee"; amount: string; date: string }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const a = await cardAccount(tx, ctx, accountId);
    const { base } = await workspaceMoneySettings(ctx, tx);
    if (a.currency !== base) throw invalid("accountId", `Charges are recorded on ${base} cards only`, "currency_mismatch");
    const cur = a.currency as CurrencyCode;
    const amount = parseAmountMinor(input.amount, cur, "amount");
    const [key, ar, en] = CHARGE_CATS[input.kind];
    const catId = await ensureCategory(tx, ctx.tenantId, key, "expense", ar, en);
    const posted = await postTransaction(tx, ctx, {
      kind: "adjustment",
      occurredOn: input.date,
      description: input.kind === "interest" ? "فوائد بطاقة ائتمانية" : input.kind === "annual_fee" ? "رسوم سنوية للبطاقة" : "رسوم بطاقة",
      amountMinor: amount,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { cardCharge: input.kind },
      idempotencyKey: `card-charge:${accountId}:${crypto.randomUUID()}`,
      lines: [line((await systemLedger(tx, ctx.tenantId, "expense")).id, "debit", amount, cur, catId), line(a.ledgerAccountId, "credit", amount, cur)],
    });
    await tx.insert(cardCharges).values({ tenantId: ctx.tenantId, accountId, kind: input.kind, chargedOn: input.date, amountMinor: amount, transactionId: posted.transactionId, createdByUserId: ctx.userId });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "card.charge_recorded", entityType: "financial_account", entityId: accountId, after: { kind: input.kind, amount: input.amount }, request });
  });
  return getCard(ctx, accountId);
}

/** Points: a count only, never money or net worth (M17-F10). */
export async function addPoints(ctx: WorkspaceContext, accountId: string, input: { points: number; date: string; note?: string | null }) {
  assertPermission(ctx, "accounts:write");
  const db = getDb();
  await cardAccount(db, ctx, accountId);
  if (!Number.isInteger(input.points) || input.points === 0) throw invalid("points", "Enter whole points, positive or negative", "invalid");
  await db.insert(cardRewards).values({ tenantId: ctx.tenantId, accountId, kind: "points", amount: BigInt(input.points), occurredOn: input.date, note: input.note?.trim() || null, createdByUserId: ctx.userId });
  return getCard(ctx, accountId);
}

/**
 * Actual cashback credited to the card, classified as the user chooses:
 * income («استرداد نقدي»), or a reduction of spending in an expense category.
 */
export async function addCashback(ctx: WorkspaceContext, accountId: string, input: { amount: string; date: string; classification: "income" | "spending_reduction"; categoryId?: string | null; note?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const a = await cardAccount(tx, ctx, accountId);
    const { base } = await workspaceMoneySettings(ctx, tx);
    if (a.currency !== base) throw invalid("accountId", `Cashback is recorded on ${base} cards only`, "currency_mismatch");
    const cur = a.currency as CurrencyCode;
    const amount = parseAmountMinor(input.amount, cur, "amount");
    let counter: LineInput;
    if (input.classification === "income") {
      counter = line((await systemLedger(tx, ctx.tenantId, "income")).id, "credit", amount, cur, await ensureCategory(tx, ctx.tenantId, "cashback", "income", "استرداد نقدي", "Cashback"));
    } else {
      if (!input.categoryId) throw invalid("categoryId", "Choose the expense category the cashback reduces", "missing");
      const [c] = await tx.select({ kind: categories.kind }).from(categories).where(and(eq(categories.id, input.categoryId), eq(categories.tenantId, ctx.tenantId)));
      if (!c || c.kind !== "expense") throw invalid("categoryId", "Choose an expense category", "invalid_category");
      counter = line((await systemLedger(tx, ctx.tenantId, "expense")).id, "credit", amount, cur, input.categoryId);
    }
    const posted = await postTransaction(tx, ctx, {
      kind: "adjustment",
      occurredOn: input.date,
      description: "استرداد نقدي من البطاقة",
      amountMinor: amount,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { cashback: input.classification },
      idempotencyKey: `card-cashback:${accountId}:${crypto.randomUUID()}`,
      lines: [line(a.ledgerAccountId, "debit", amount, cur), counter],
    });
    await tx.insert(cardRewards).values({ tenantId: ctx.tenantId, accountId, kind: "cashback", amount, occurredOn: input.date, note: input.note?.trim() || null, transactionId: posted.transactionId, createdByUserId: ctx.userId });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "card.cashback_recorded", entityType: "financial_account", entityId: accountId, after: { amount: input.amount, classification: input.classification }, request });
  });
  return getCard(ctx, accountId);
}
