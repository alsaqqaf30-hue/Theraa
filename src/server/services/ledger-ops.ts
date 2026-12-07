import "server-only";
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { CURRENCY_CODES, Money, isCurrencyCode, minorUnitOf, type CurrencyCode } from "@/lib/money";
import { convert } from "@/lib/money/exchange";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import {
  categories,
  exchangeRateSnapshots,
  financialAccounts,
  journalEntries,
  journalEntryLines,
  ledgerAccounts,
  transactionSources,
  transactions,
  transactionTags,
} from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import {
  accountForPosting,
  assertCategory,
  balanceWithFx,
  buildCaptureLines,
  functionalOf,
  insertEntry,
  liveEntry,
  lockTxn,
  parseAmountMinor,
  postTransaction,
  reverseEntry,
  workspaceMoneySettings,
  type LineInput,
} from "./ledger";

/**
 * Phase 1 operations on posted money: transfers (M06-F04), refunds (M06-F06),
 * edits of posted transactions (M06-F07) and search/filter/sort/paging
 * (M06-F09..F11). Every change is a NEW balanced journal entry; posted lines
 * are never updated (DB triggers enforce this).
 */

const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);

async function existingByKey(tx: DbExecutor, ctx: WorkspaceContext, key: string) {
  const [t] = await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.tenantId, ctx.tenantId), eq(transactions.idempotencyKey, key)));
  return t?.id ?? null;
}

// ----------------------------------------------------------------- transfers

export interface TransferInput {
  fromAccountId: string;
  toAccountId: string;
  /** In the FROM account currency. */
  amount: string;
  /** Required when the accounts differ in currency: what arrived, in the TO account currency. */
  toAmount?: string | null;
  /** Foreign→base rate, required when one side is not the base currency. */
  fxRate?: string | null;
  /** Optional bank fee in the FROM account currency, posted as a separate expense. */
  fee?: string | null;
  feeCategoryId?: string | null;
  date: string;
  description?: string | null;
  eventKey: string;
}

/**
 * DR destination / CR source. A transfer is excluded from income and expense
 * (reports and budgets skip kind = transfer), so total cash is preserved.
 * Cross-currency: one side must be the base currency; the rounding gap
 * between the two sides is booked to FX gain/loss explicitly.
 */
export async function createTransfer(ctx: WorkspaceContext, input: TransferInput, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  if (input.fromAccountId === input.toAccountId) throw invalid("toAccountId", "Choose two different accounts", "same_account");
  const key = `transfer:${input.eventKey}`;
  return getDb().transaction(async (tx) => {
    const prior = await existingByKey(tx, ctx, key);
    if (prior) return { transactionId: prior, feeTransactionId: await existingByKey(tx, ctx, `${key}:fee`), created: false };
    const { base } = await workspaceMoneySettings(ctx, tx);
    const from = await accountForPosting(tx, ctx, input.fromAccountId, "fromAccountId");
    const to = await accountForPosting(tx, ctx, input.toAccountId, "toAccountId");
    if (from.ledgerAccountId === to.ledgerAccountId) throw invalid("toAccountId", "A debit card and its bank account are the same money; choose two different accounts", "same_account");
    const fromCur = from.currency as CurrencyCode;
    const toCur = to.currency as CurrencyCode;
    const amount = parseAmountMinor(input.amount, fromCur);
    let lines: LineInput[];
    if (fromCur === toCur) {
      const f = await functionalOf(tx, ctx, base, fromCur, amount, input.fxRate);
      lines = [
        { ledgerAccountId: to.ledgerAccountId, direction: "debit", amountMinor: amount, currency: toCur, functionalMinor: f.functional, snapshotId: f.snapshotId },
        { ledgerAccountId: from.ledgerAccountId, direction: "credit", amountMinor: amount, currency: fromCur, functionalMinor: f.functional, snapshotId: f.snapshotId },
      ];
    } else {
      if (fromCur !== base && toCur !== base) throw invalid("toAccountId", `One side of a cross-currency transfer must be in ${base}`, "currency_mismatch");
      if (!input.toAmount) throw invalid("toAmount", "Enter the amount that arrived in the destination currency", "missing");
      const toMinor = parseAmountMinor(input.toAmount, toCur, "toAmount");
      const foreignIsFrom = fromCur !== base;
      const f = foreignIsFrom ? await functionalOf(tx, ctx, base, fromCur, amount, input.fxRate) : await functionalOf(tx, ctx, base, toCur, toMinor, input.fxRate);
      lines = [
        { ledgerAccountId: to.ledgerAccountId, direction: "debit", amountMinor: toMinor, currency: toCur, functionalMinor: foreignIsFrom ? toMinor : f.functional, snapshotId: foreignIsFrom ? null : f.snapshotId },
        { ledgerAccountId: from.ledgerAccountId, direction: "credit", amountMinor: amount, currency: fromCur, functionalMinor: foreignIsFrom ? f.functional : amount, snapshotId: foreignIsFrom ? f.snapshotId : null },
      ];
      lines = await balanceWithFx(tx, ctx, base, lines);
    }
    const description = input.description?.trim().slice(0, 200) || `${from.name} → ${to.name}`;
    const { transactionId } = await postTransaction(tx, ctx, {
      kind: "transfer",
      occurredOn: input.date,
      description,
      amountMinor: amount,
      currency: fromCur,
      sourceType: "manual",
      sourceMeta: { channel: "manual", fromAccountId: from.id, toAccountId: to.id },
      idempotencyKey: key,
      lines,
    });
    let feeTransactionId: string | null = null;
    if (input.fee && !/^0+([.,]0+)?$/.test(input.fee.trim())) {
      if (!input.feeCategoryId) throw invalid("feeCategoryId", "Choose an expense category for the fee", "missing");
      const feeMinor = parseAmountMinor(input.fee, fromCur, "fee");
      const feeLines = await buildCaptureLines(tx, ctx, { kind: "expense", amountMinor: feeMinor, currency: fromCur, categoryId: input.feeCategoryId, financialAccountId: from.id, fxRate: input.fxRate ?? null });
      feeTransactionId = (
        await postTransaction(tx, ctx, {
          kind: "expense",
          occurredOn: input.date,
          description: `fee: ${description}`.slice(0, 200),
          amountMinor: feeMinor,
          currency: fromCur,
          sourceType: "manual",
          sourceMeta: { channel: "manual", transferId: transactionId },
          idempotencyKey: `${key}:fee`,
          lines: feeLines,
        })
      ).transactionId;
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "transaction.transfer_posted", entityType: "transaction", entityId: transactionId, after: { from: from.id, to: to.id, amount: input.amount, currency: fromCur, feeTransactionId }, request });
    return { transactionId, feeTransactionId, created: true };
  });
}

// ------------------------------------------------------------------- refunds

export interface RefundInput {
  amount: string;
  date: string;
  categoryId?: string | null;
  description?: string | null;
  eventKey: string;
}

async function refundedSoFar(tx: DbExecutor, ctx: WorkspaceContext, originalId: string) {
  const [r] = await tx
    .select({ total: sql<string>`coalesce(sum(${transactions.amountMinor}), 0)::text` })
    .from(transactions)
    .where(and(eq(transactions.tenantId, ctx.tenantId), eq(transactions.kind, "refund"), eq(transactions.reversesTransactionId, originalId), inArray(transactions.status, ["posted", "reconciled"])));
  return BigInt(r?.total ?? "0");
}

/**
 * Full or partial refund linked to a posted expense: DR the original account,
 * CR the original expense category, at the ORIGINAL exchange rate. Refunds
 * can never exceed what was spent. Reports and budgets subtract it.
 */
export async function createRefund(ctx: WorkspaceContext, originalId: string, input: RefundInput, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  const key = `refund:${input.eventKey}`;
  return getDb().transaction(async (tx) => {
    const prior = await existingByKey(tx, ctx, key);
    if (prior) return { transactionId: prior, created: false };
    const orig = await lockTxn(tx, ctx, originalId);
    if (orig.kind !== "expense" || !["posted", "reconciled"].includes(orig.status)) throw conflict("Only a posted expense can be refunded");
    const cur = orig.currency as CurrencyCode;
    const amount = parseAmountMinor(input.amount, cur);
    const already = await refundedSoFar(tx, ctx, orig.id);
    if (already + amount > orig.amountMinor) throw invalid("amount", `At most ${Money.ofMinor(orig.amountMinor - already, cur).toDecimalString()} ${cur} can still be refunded`, "refund_exceeds");
    const entry = await liveEntry(tx, ctx, orig.id);
    if (!entry) throw conflict("Original entry not found");
    const lines = await tx
      .select({ l: journalEntryLines, cls: ledgerAccounts.accountClass })
      .from(journalEntryLines)
      .innerJoin(ledgerAccounts, and(eq(ledgerAccounts.id, journalEntryLines.ledgerAccountId), eq(ledgerAccounts.tenantId, journalEntryLines.tenantId)))
      .where(eq(journalEntryLines.journalEntryId, entry.id))
      .orderBy(asc(journalEntryLines.lineNo));
    const catLines = lines.filter((x) => x.l.categoryId && x.cls === "expense");
    const accLine = lines.find((x) => x.cls === "asset" || x.cls === "liability");
    if (catLines.length === 0 || !accLine) throw conflict("Original entry has no category or account line");
    const catLine = input.categoryId ? catLines.find((x) => x.l.categoryId === input.categoryId) : catLines[0];
    if (!catLine) throw invalid("categoryId", "Choose one of the original expense's categories", "invalid_category");
    const { base } = await workspaceMoneySettings(ctx, tx);
    let rate: string | null = null;
    if (cur !== base) {
      const [snap] = await tx.select({ rate: exchangeRateSnapshots.rate }).from(exchangeRateSnapshots).where(eq(exchangeRateSnapshots.id, catLine.l.exchangeRateSnapshotId!));
      rate = snap.rate;
    }
    const functional = rate ? convert(Money.ofMinor(amount, cur), base, rate).amountMinor : amount;
    const snapshotId = rate ? catLine.l.exchangeRateSnapshotId : null;
    const accIsForeign = accLine.l.currency !== base;
    const refundLines = await balanceWithFx(tx, ctx, base, [
      accIsForeign
        ? { ledgerAccountId: accLine.l.ledgerAccountId, direction: "debit", amountMinor: amount, currency: cur, functionalMinor: functional, snapshotId }
        : { ledgerAccountId: accLine.l.ledgerAccountId, direction: "debit", amountMinor: functional, currency: base, functionalMinor: functional, snapshotId: null },
      { ledgerAccountId: catLine.l.ledgerAccountId, direction: "credit", amountMinor: amount, currency: cur, functionalMinor: functional, snapshotId, categoryId: catLine.l.categoryId },
    ]);
    const { transactionId } = await postTransaction(tx, ctx, {
      kind: "refund",
      occurredOn: input.date,
      description: input.description?.trim().slice(0, 200) || orig.description,
      amountMinor: amount,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { channel: "manual", refundOf: orig.id },
      idempotencyKey: key,
      reversesTransactionId: orig.id,
      lines: refundLines,
    });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "transaction.refund_posted", entityType: "transaction", entityId: transactionId, after: { refundOf: orig.id, amount: input.amount, currency: cur }, request });
    return { transactionId, created: true };
  });
}

export { refundedSoFar };

// ---------------------------------------------------------------------- edit

export interface EditInput {
  version: number;
  amount: string;
  date: string;
  categoryId?: string | null;
  splits?: { categoryId: string; amount: string }[] | null;
  financialAccountId: string;
  description?: string | null;
  fxRate?: string | null;
  reason: string;
}

/**
 * Corrects a posted expense/income (M06-F07): the live entry is reversed ON
 * ITS OWN DATE and a new entry is posted for the corrected values, both on
 * the same transaction. Totals move to the new values; the old entry, the
 * reversal and an audit before/after stay as history.
 */
export async function editTransaction(ctx: WorkspaceContext, id: string, input: EditInput, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  assertPermission(ctx, "transactions:void");
  return getDb().transaction(async (tx) => {
    const t = await lockTxn(tx, ctx, id);
    if (t.version !== input.version) throw conflict("Transaction was modified elsewhere; reload and try again");
    if (t.status !== "posted" || (t.kind !== "expense" && t.kind !== "income")) throw conflict("Only posted expenses and income can be edited; void and re-enter others");
    const cur = t.currency as CurrencyCode;
    const amountMinor = parseAmountMinor(input.amount, cur);
    if (t.kind === "expense") {
      const refunded = await refundedSoFar(tx, ctx, t.id);
      if (amountMinor < refunded) throw invalid("amount", "Amount cannot be below what was already refunded", "below_refunded");
    }
    const entry = await liveEntry(tx, ctx, t.id);
    if (!entry) throw conflict("Nothing to edit");
    const before = await describeEntry(tx, ctx, t, entry.id);
    const splits = input.splits && input.splits.length > 1 ? input.splits.map((s, i) => ({ categoryId: s.categoryId, amountMinor: parseAmountMinor(s.amount, cur, `splits.${i}.amount`) })) : null;
    if (!splits && input.categoryId) await assertCategory(tx, ctx, input.categoryId, t.kind);
    const lines = await buildCaptureLines(tx, ctx, { kind: t.kind, amountMinor, currency: cur, categoryId: input.categoryId ?? null, splits, financialAccountId: input.financialAccountId, fxRate: input.fxRate ?? null });
    await reverseEntry(tx, ctx, t, entry.id, entry.entryDate, `edit: ${input.reason}`.slice(0, 200));
    const description = input.description?.trim().slice(0, 200) || null;
    await insertEntry(tx, ctx, { transactionId: t.id, sourceId: t.sourceId, date: input.date, description, lines });
    await tx
      .update(transactions)
      .set({ occurredAt: new Date(`${input.date}T12:00:00Z`), amountMinor, description, version: t.version + 1, updatedAt: new Date() })
      .where(eq(transactions.id, t.id));
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "transaction.edited",
      entityType: "transaction",
      entityId: t.id,
      before,
      after: { date: input.date, amount: input.amount, currency: cur, description, categoryId: input.categoryId ?? null, splits: input.splits ?? null, financialAccountId: input.financialAccountId },
      metadata: { reason: input.reason },
      request,
    });
    return { id: t.id, version: t.version + 1 };
  });
}

async function describeEntry(tx: DbExecutor, ctx: WorkspaceContext, t: typeof transactions.$inferSelect, entryId: string) {
  const lines = await tx.select().from(journalEntryLines).where(and(eq(journalEntryLines.journalEntryId, entryId), eq(journalEntryLines.tenantId, ctx.tenantId)));
  const cats = lines.filter((l) => l.categoryId).map((l) => ({ categoryId: l.categoryId, amountMinor: l.amountMinor.toString() }));
  return { date: t.occurredAt.toISOString().slice(0, 10), amountMinor: t.amountMinor.toString(), currency: t.currency, description: t.description, categories: cats };
}

// -------------------------------------------------------------------- search

export const TXN_SORTS = ["date_desc", "date_asc", "amount_desc", "amount_asc", "description_asc"] as const;
export type TxnSort = (typeof TXN_SORTS)[number];

export interface TxnQuery {
  q?: string;
  from?: string;
  to?: string;
  accountId?: string;
  categoryId?: string;
  kind?: "expense" | "income" | "transfer" | "refund";
  status?: "posted" | "void" | "reconciled";
  /** Decimal amounts compared in each transaction's own currency. */
  minAmount?: string;
  maxAmount?: string;
  sort?: TxnSort;
  /** M06-F14: only transactions carrying this tag. */
  tag?: string;
  page?: number;
  pageSize?: number;
}

export interface TxnListRow {
  id: string;
  kind: string;
  status: string;
  date: string;
  description: string | null;
  amountMinor: bigint;
  currency: string;
  categoryNamesAr: string[];
  categoryNamesEn: string[];
  categoryIds: string[];
  accountName: string | null;
  /** Transfers: destination account. */
  toAccountName: string | null;
  financialAccountId: string | null;
  channel: string | null;
  refundOf: string | null;
  refundedMinor: bigint;
  version: number;
  notes: string | null;
  tags: string[];
}

const decimalToMinorAny = (s: string) => {
  // Comparison at 3 decimal places covers every supported currency (0/2/3 dp).
  const m = /^(\d{1,13})(?:[.,](\d{1,3}))?$/.exec(s.trim());
  if (!m) throw invalid("minAmount", "Invalid amount", "invalid_amount");
  return BigInt(m[1]) * 1000n + BigInt((m[2] ?? "").padEnd(3, "0"));
};

/**
 * Filtered, sorted, paged list (M06-F09..F11). Sort keys always end with
 * created_at and id, so paging a fixed set never skips or repeats a row.
 */
export async function searchTransactions(ctx: WorkspaceContext, query: TxnQuery = {}, db: DbExecutor = getDb()) {
  assertPermission(ctx, "transactions:read");
  const pageSize = Math.max(1, Math.min(100, query.pageSize ?? 25));
  const page = Math.max(1, Math.min(10_000, query.page ?? 1));
  const conds: SQL[] = [eq(transactions.tenantId, ctx.tenantId), inArray(transactions.kind, query.kind ? [query.kind] : ["expense", "income", "transfer", "refund"])];
  if (query.status) conds.push(eq(transactions.status, query.status));
  if (query.from) conds.push(gte(transactions.occurredAt, new Date(`${query.from}T00:00:00Z`)));
  if (query.to) conds.push(lte(transactions.occurredAt, new Date(`${query.to}T23:59:59Z`)));
  // Amount in minor units scaled to 3 dp by the currency's minor unit.
  const three = CURRENCY_CODES.filter((c) => minorUnitOf(c) === 3);
  const zero = CURRENCY_CODES.filter((c) => minorUnitOf(c) === 0);
  const scaled = sql`(${transactions.amountMinor} * (case when ${transactions.currency} in (${sql.join(three.map((c) => sql`${c}`), sql`, `)}) then 1 when ${transactions.currency} in (${sql.join(zero.map((c) => sql`${c}`), sql`, `)}) then 1000 else 10 end))`;
  if (query.minAmount) conds.push(sql`${scaled} >= ${decimalToMinorAny(query.minAmount).toString()}::bigint`);
  if (query.maxAmount) conds.push(sql`${scaled} <= ${decimalToMinorAny(query.maxAmount).toString()}::bigint`);
  if (query.accountId) {
    conds.push(sql`exists (select 1 from journal_entry_lines l join journal_entries e on e.id = l.journal_entry_id join financial_accounts fa on fa.ledger_account_id = l.ledger_account_id and fa.tenant_id = l.tenant_id
      where e.transaction_id = ${transactions.id} and l.tenant_id = ${ctx.tenantId} and fa.id = ${query.accountId})`);
  }
  if (query.categoryId) {
    conds.push(sql`exists (select 1 from journal_entry_lines l join journal_entries e on e.id = l.journal_entry_id join categories c on c.id = l.category_id and c.tenant_id = l.tenant_id
      where e.transaction_id = ${transactions.id} and l.tenant_id = ${ctx.tenantId} and (c.id = ${query.categoryId} or c.parent_id = ${query.categoryId}))`);
  }
  const q = query.q?.trim().slice(0, 100);
  if (q) {
    const pat = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    conds.push(
      or(
        ilike(transactions.description, pat),
        ilike(transactions.notes, pat),
        sql`exists (select 1 from transaction_tags tg where tg.transaction_id = ${transactions.id} and tg.tenant_id = ${ctx.tenantId} and tg.tag ilike ${pat})`,
        sql`exists (select 1 from journal_entry_lines l join journal_entries e on e.id = l.journal_entry_id
          left join categories c on c.id = l.category_id and c.tenant_id = l.tenant_id
          left join financial_accounts fa on fa.ledger_account_id = l.ledger_account_id and fa.tenant_id = l.tenant_id
          where e.transaction_id = ${transactions.id} and l.tenant_id = ${ctx.tenantId}
            and (c.name_ar ilike ${pat} or c.name_en ilike ${pat} or fa.name ilike ${pat}))`,
      )!,
    );
  }
  const tag = query.tag?.trim().replace(/^#+/, "").toLowerCase();
  if (tag) conds.push(sql`exists (select 1 from transaction_tags tg where tg.transaction_id = ${transactions.id} and tg.tenant_id = ${ctx.tenantId} and tg.tag = ${tag})`);
  const where = and(...conds);
  const order = (() => {
    switch (query.sort ?? "date_desc") {
      case "date_asc":
        return [asc(transactions.occurredAt), asc(transactions.createdAt), asc(transactions.id)];
      case "amount_desc":
        return [desc(transactions.amountMinor), desc(transactions.createdAt), desc(transactions.id)];
      case "amount_asc":
        return [asc(transactions.amountMinor), asc(transactions.createdAt), asc(transactions.id)];
      case "description_asc":
        return [sql`${transactions.description} asc nulls last`, asc(transactions.createdAt), asc(transactions.id)];
      default:
        return [desc(transactions.occurredAt), desc(transactions.createdAt), desc(transactions.id)];
    }
  })();
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(transactions).where(where);
  const rows = await db
    .select({ t: transactions, meta: transactionSources.metadata })
    .from(transactions)
    .innerJoin(transactionSources, and(eq(transactionSources.id, transactions.sourceId), eq(transactionSources.tenantId, transactions.tenantId)))
    .where(where)
    .orderBy(...order)
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const items = await decorate(ctx, rows, db);
  return { items, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

async function decorate(ctx: WorkspaceContext, rows: { t: typeof transactions.$inferSelect; meta: unknown }[], db: DbExecutor): Promise<TxnListRow[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.t.id);
  const lines = await db
    .select({
      transactionId: journalEntries.transactionId,
      direction: journalEntryLines.direction,
      categoryId: journalEntryLines.categoryId,
      catAr: categories.nameAr,
      catEn: categories.nameEn,
      accountId: financialAccounts.id,
      accountName: financialAccounts.name,
    })
    .from(journalEntryLines)
    .innerJoin(journalEntries, and(eq(journalEntries.id, journalEntryLines.journalEntryId), eq(journalEntries.tenantId, journalEntryLines.tenantId)))
    .leftJoin(categories, and(eq(categories.id, journalEntryLines.categoryId), eq(categories.tenantId, journalEntryLines.tenantId)))
    .leftJoin(financialAccounts, and(eq(financialAccounts.ledgerAccountId, journalEntryLines.ledgerAccountId), eq(financialAccounts.tenantId, journalEntryLines.tenantId)))
    .where(and(eq(journalEntryLines.tenantId, ctx.tenantId), inArray(journalEntries.transactionId, ids), isNull(journalEntries.reversalOfEntryId), eq(journalEntries.status, "posted")))
    .orderBy(asc(journalEntryLines.lineNo));
  // Void transactions have no live entry: fall back to the last reversed original.
  const missing = ids.filter((id) => !lines.some((l) => l.transactionId === id));
  const fallback = missing.length
    ? await db
        .select({
          transactionId: journalEntries.transactionId,
          direction: journalEntryLines.direction,
          categoryId: journalEntryLines.categoryId,
          catAr: categories.nameAr,
          catEn: categories.nameEn,
          accountId: financialAccounts.id,
          accountName: financialAccounts.name,
        })
        .from(journalEntryLines)
        .innerJoin(journalEntries, and(eq(journalEntries.id, journalEntryLines.journalEntryId), eq(journalEntries.tenantId, journalEntryLines.tenantId)))
        .leftJoin(categories, and(eq(categories.id, journalEntryLines.categoryId), eq(categories.tenantId, journalEntryLines.tenantId)))
        .leftJoin(financialAccounts, and(eq(financialAccounts.ledgerAccountId, journalEntryLines.ledgerAccountId), eq(financialAccounts.tenantId, journalEntryLines.tenantId)))
        .where(and(eq(journalEntryLines.tenantId, ctx.tenantId), inArray(journalEntries.transactionId, missing), isNull(journalEntries.reversalOfEntryId)))
        .orderBy(desc(journalEntries.postedAt), asc(journalEntryLines.lineNo))
    : [];
  const refunds = await db
    .select({ of: transactions.reversesTransactionId, total: sql<string>`sum(${transactions.amountMinor})::text` })
    .from(transactions)
    .where(and(eq(transactions.tenantId, ctx.tenantId), eq(transactions.kind, "refund"), inArray(transactions.reversesTransactionId, ids), inArray(transactions.status, ["posted", "reconciled"])))
    .groupBy(transactions.reversesTransactionId);
  const tagRows = await db.select({ id: transactionTags.transactionId, tag: transactionTags.tag }).from(transactionTags).where(and(eq(transactionTags.tenantId, ctx.tenantId), inArray(transactionTags.transactionId, ids))).orderBy(asc(transactionTags.tag));
  return rows.map(({ t, meta }) => {
    let mine = lines.filter((l) => l.transactionId === t.id);
    if (mine.length === 0) {
      const fb = fallback.filter((l) => l.transactionId === t.id);
      mine = fb;
    }
    const cats = mine.filter((l) => l.categoryId && l.catAr);
    const uniq = <T,>(xs: T[]) => [...new Set(xs)];
    const accs = mine.filter((l) => l.accountName);
    const isTransfer = t.kind === "transfer";
    const fromAcc = isTransfer ? accs.find((a) => a.direction === "credit") : accs[0];
    const toAcc = isTransfer ? accs.find((a) => a.direction === "debit") : null;
    return {
      id: t.id,
      kind: t.kind,
      status: t.status,
      date: t.occurredAt.toISOString().slice(0, 10),
      description: t.description,
      amountMinor: t.amountMinor,
      currency: t.currency,
      categoryIds: uniq(cats.map((c) => c.categoryId!)),
      categoryNamesAr: uniq(cats.map((c) => c.catAr!)),
      categoryNamesEn: uniq(cats.map((c) => c.catEn!)),
      accountName: fromAcc?.accountName ?? null,
      financialAccountId: fromAcc?.accountId ?? null,
      toAccountName: toAcc?.accountName ?? null,
      channel: (meta as { channel?: string })?.channel ?? null,
      refundOf: t.reversesTransactionId,
      refundedMinor: BigInt(refunds.find((r) => r.of === t.id)?.total ?? "0"),
      version: t.version,
      notes: t.notes,
      tags: tagRows.filter((r) => r.id === t.id).map((r) => r.tag),
    };
  });
}

/** One transaction with its editable values (for the edit form). */
export async function getTransactionDetail(ctx: WorkspaceContext, id: string, db: DbExecutor = getDb()) {
  assertPermission(ctx, "transactions:read");
  const [t] = await db.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.tenantId, ctx.tenantId)));
  if (!t) throw notFound("Transaction not found");
  const entry = await liveEntry(db, ctx, t.id);
  const lines = entry ? await db.select().from(journalEntryLines).where(and(eq(journalEntryLines.journalEntryId, entry.id), eq(journalEntryLines.tenantId, ctx.tenantId))).orderBy(asc(journalEntryLines.lineNo)) : [];
  const cur = t.currency as CurrencyCode;
  const cats = lines.filter((l) => l.categoryId);
  let financialAccountId: string | null = null;
  if (lines.length) {
    const [a] = await db
      .select({ id: financialAccounts.id })
      .from(financialAccounts)
      .where(and(eq(financialAccounts.tenantId, ctx.tenantId), inArray(financialAccounts.ledgerAccountId, lines.map((l) => l.ledgerAccountId))));
    financialAccountId = a?.id ?? null;
  }
  let fxRate: string | null = null;
  const snapId = cats.find((c) => c.exchangeRateSnapshotId)?.exchangeRateSnapshotId;
  if (snapId) {
    const [s] = await db.select({ rate: exchangeRateSnapshots.rate }).from(exchangeRateSnapshots).where(eq(exchangeRateSnapshots.id, snapId));
    fxRate = s?.rate.replace(/\.?0+$/, "") ?? null;
  }
  const isCur = isCurrencyCode(cur);
  return {
    id: t.id,
    kind: t.kind,
    status: t.status,
    version: t.version,
    date: t.occurredAt.toISOString().slice(0, 10),
    description: t.description,
    amount: isCur ? Money.ofMinor(t.amountMinor, cur).toDecimalString() : t.amountMinor.toString(),
    currency: t.currency,
    categoryId: cats[0]?.categoryId ?? null,
    splits: cats.length > 1 ? cats.map((c) => ({ categoryId: c.categoryId!, amount: Money.ofMinor(c.amountMinor, cur).toDecimalString() })) : null,
    financialAccountId,
    fxRate,
  };
}

