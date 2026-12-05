import "server-only";
import { and, asc, desc, eq, gte, inArray, isNull, like, lte, sql } from "drizzle-orm";
import { DecimalFormatError, Money, PrecisionError, isCurrencyCode, type CurrencyCode } from "@/lib/money";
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
  tenants,
  transactionSources,
  transactions,
} from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";

/**
 * Phase 1 posting, balances and reports. Every figure shown to the user is a
 * SQL aggregate over finalized journal lines of posted/reconciled
 * transactions; nothing here (or anywhere) asks a model for a total.
 */

export const MAX_AMOUNT_MINOR = 10n ** 13n;
export const ACCOUNT_KINDS = ["bank_current", "bank_savings", "cash_wallet", "digital_wallet", "credit_card"] as const;
export type CreatableAccountKind = (typeof ACCOUNT_KINDS)[number];
const LIABILITY_KINDS = new Set<string>(["credit_card"]);

const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);

export async function workspaceMoneySettings(ctx: WorkspaceContext, db: DbExecutor = getDb()) {
  const [row] = await db.select({ base: tenants.baseCurrency, tz: tenants.timezone }).from(tenants).where(eq(tenants.id, ctx.tenantId));
  if (!row || !isCurrencyCode(row.base)) throw notFound("Workspace not found");
  return { base: row.base as CurrencyCode, timezone: row.tz };
}

export function parseAmountMinor(input: string, currency: CurrencyCode, path = "amount"): bigint {
  let m: Money;
  try {
    m = Money.parse(input, currency);
  } catch (err) {
    if (err instanceof DecimalFormatError || err instanceof PrecisionError) throw invalid(path, err.message, "invalid_amount");
    throw err;
  }
  if (m.amountMinor <= 0n) throw invalid(path, "Amount must be greater than zero", "too_small");
  if (m.amountMinor > MAX_AMOUNT_MINOR) throw invalid(path, "Amount is too large", "too_big");
  return m.amountMinor;
}

export function validateRate(rate: string | null | undefined): string {
  if (!rate || !/^\d{1,10}(\.\d{1,12})?$/.test(rate.trim()) || /^0+(\.0+)?$/.test(rate.trim())) {
    throw invalid("fxRate", "A positive exchange rate is required for a foreign-currency amount", "fx_rate_required");
  }
  return rate.trim();
}

async function systemLedger(tx: DbExecutor, tenantId: string, key: string) {
  const [row] = await tx
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code })
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.tenantId, tenantId), eq(ledgerAccounts.systemKey, key)));
  if (!row) throw new Error(`system ledger account ${key} missing`);
  return row;
}

/** Converts `amountMinor` of `currency` into the base currency, writing a manual FX snapshot when needed. */
async function functionalOf(
  tx: DbExecutor,
  ctx: WorkspaceContext,
  base: CurrencyCode,
  currency: CurrencyCode,
  amountMinor: bigint,
  rate: string | null | undefined,
) {
  if (currency === base) return { functional: amountMinor, snapshotId: null as string | null };
  const r = validateRate(rate);
  const functional = convert(Money.ofMinor(amountMinor, currency), base, r).amountMinor;
  if (functional <= 0n) throw invalid("fxRate", "Converted amount rounds to zero", "fx_too_small");
  const [snap] = await tx
    .insert(exchangeRateSnapshots)
    .values({
      tenantId: ctx.tenantId,
      baseCurrency: currency,
      quoteCurrency: base,
      rate: r,
      effectiveAt: new Date(),
      source: "manual",
      sourceReference: "entered at posting",
      createdByUserId: ctx.userId,
    })
    .returning({ id: exchangeRateSnapshots.id });
  return { functional, snapshotId: snap.id };
}

interface LineInput {
  ledgerAccountId: string;
  direction: "debit" | "credit";
  amountMinor: bigint;
  currency: string;
  functionalMinor: bigint;
  snapshotId: string | null;
  categoryId?: string | null;
}

interface PostInput {
  kind: "expense" | "income" | "opening_balance";
  occurredOn: string;
  description: string | null;
  amountMinor: bigint;
  currency: string;
  sourceType: "manual" | "opening_balance" | "whatsapp";
  sourceMeta: Record<string, unknown>;
  idempotencyKey: string;
  lines: LineInput[];
}

/** Writes source + posted transaction + balanced journal entry. The DB re-validates balance and FX at COMMIT. */
async function postTransaction(tx: DbExecutor, ctx: WorkspaceContext, p: PostInput) {
  const [src] = await tx
    .insert(transactionSources)
    .values({ tenantId: ctx.tenantId, sourceType: p.sourceType, capturedByUserId: ctx.userId, idempotencyKey: p.idempotencyKey, metadata: p.sourceMeta })
    .returning({ id: transactionSources.id });
  const [t] = await tx
    .insert(transactions)
    .values({
      tenantId: ctx.tenantId,
      kind: p.kind,
      status: "posted",
      occurredAt: new Date(`${p.occurredOn}T12:00:00Z`),
      description: p.description,
      amountMinor: p.amountMinor,
      currency: p.currency,
      sourceId: src.id,
      idempotencyKey: p.idempotencyKey,
      createdByUserId: ctx.userId,
    })
    .returning({ id: transactions.id });
  const [je] = await tx
    .insert(journalEntries)
    .values({ tenantId: ctx.tenantId, transactionId: t.id, sourceId: src.id, entryDate: p.occurredOn, postedByUserId: ctx.userId, description: p.description })
    .returning({ id: journalEntries.id });
  await tx.insert(journalEntryLines).values(
    p.lines.map((l, i) => ({
      journalEntryId: je.id,
      tenantId: ctx.tenantId,
      lineNo: i + 1,
      ledgerAccountId: l.ledgerAccountId,
      direction: l.direction,
      amountMinor: l.amountMinor,
      currency: l.currency,
      functionalAmountMinor: l.functionalMinor,
      exchangeRateSnapshotId: l.snapshotId,
      categoryId: l.categoryId ?? null,
    })),
  );
  return { transactionId: t.id, journalEntryId: je.id };
}

// ------------------------------------------------------------------ accounts

export interface CreateAccountInput {
  kind: CreatableAccountKind;
  name: string;
  currency: string;
  openingBalance?: string | null;
  openingDate?: string | null;
  fxRate?: string | null;
  institutionName?: string | null;
}

export interface AccountView {
  id: string;
  kind: string;
  name: string;
  currency: string;
  institutionName: string | null;
  isLiability: boolean;
  /** Asset: money held. Liability: amount owed. In the account currency, minor units. */
  balanceMinor: bigint;
}

export async function listAccounts(ctx: WorkspaceContext, db: DbExecutor = getDb()): Promise<AccountView[]> {
  assertPermission(ctx, "accounts:read");
  const rows = await db
    .select({
      a: financialAccounts,
      net: sql<string>`coalesce((
        select sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end)
        from journal_entry_lines l join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
        where l.tenant_id = "financial_accounts"."tenant_id" and l.ledger_account_id = "financial_accounts"."ledger_account_id"
          and e.finalized_at is not null), 0)::text`,
    })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.tenantId, ctx.tenantId), isNull(financialAccounts.archivedAt)))
    .orderBy(asc(financialAccounts.displayOrder), asc(financialAccounts.createdAt));
  return rows.map(({ a, net }) => {
    const liab = LIABILITY_KINDS.has(a.kind);
    return {
      id: a.id,
      kind: a.kind,
      name: a.name,
      currency: a.currency,
      institutionName: a.institutionName,
      isLiability: liab,
      balanceMinor: liab ? -BigInt(net) : BigInt(net),
    };
  });
}

async function nextCode(tx: DbExecutor, tenantId: string, prefix: string) {
  const rows = await tx
    .select({ code: ledgerAccounts.code })
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.tenantId, tenantId), like(ledgerAccounts.code, `${prefix}%`)));
  let n = 1;
  const used = new Set(rows.map((r) => r.code));
  while (used.has(`${prefix}${String(n).padStart(2, "0")}`)) n++;
  if (n > 99) throw conflict("Too many accounts of this type");
  return `${prefix}${String(n).padStart(2, "0")}`;
}

export async function createAccount(ctx: WorkspaceContext, input: CreateAccountInput, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  if (!isCurrencyCode(input.currency)) throw invalid("currency", "Unsupported currency");
  const currency = input.currency;
  const id = await getDb().transaction(async (tx) => {
    const { base, timezone } = await workspaceMoneySettings(ctx, tx);
    const liab = LIABILITY_KINDS.has(input.kind);
    const parent = await systemLedger(tx, ctx.tenantId, liab ? "credit_cards" : "cash_and_bank");
    const code = await nextCode(tx, ctx.tenantId, liab ? "21" : "11");
    const [la] = await tx
      .insert(ledgerAccounts)
      .values({ tenantId: ctx.tenantId, code, nameAr: input.name, nameEn: input.name, accountClass: liab ? "liability" : "asset", parentId: parent.id, currency })
      .returning({ id: ledgerAccounts.id });
    const [acc] = await tx
      .insert(financialAccounts)
      .values({
        tenantId: ctx.tenantId,
        ledgerAccountId: la.id,
        kind: input.kind,
        name: input.name,
        currency,
        institutionName: input.institutionName || null,
        createdByUserId: ctx.userId,
      })
      .returning({ id: financialAccounts.id });

    const opening = input.openingBalance?.trim();
    if (opening && !/^0+([.,]0+)?$/.test(opening)) {
      const amountMinor = parseAmountMinor(opening, currency, "openingBalance");
      const occurredOn = input.openingDate || new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
      const { functional, snapshotId } = await functionalOf(tx, ctx, base, currency, amountMinor, input.fxRate);
      const equity = await systemLedger(tx, ctx.tenantId, "opening_balance_equity");
      const accountSide = liab ? "credit" : "debit";
      await postTransaction(tx, ctx, {
        kind: "opening_balance",
        occurredOn,
        description: input.name,
        amountMinor,
        currency,
        sourceType: "opening_balance",
        sourceMeta: { financialAccountId: acc.id },
        idempotencyKey: `opening:${acc.id}`,
        lines: [
          { ledgerAccountId: la.id, direction: accountSide, amountMinor, currency, functionalMinor: functional, snapshotId },
          { ledgerAccountId: equity.id, direction: accountSide === "debit" ? "credit" : "debit", amountMinor: functional, currency: base, functionalMinor: functional, snapshotId: null },
        ],
      });
    }
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "account.created",
      entityType: "financial_account",
      entityId: acc.id,
      after: { kind: input.kind, currency, openingBalance: opening || null },
      request,
    });
    return acc.id;
  });
  // Read after COMMIT: balances only count finalized (committed) journal entries.
  return (await listAccounts(ctx)).find((a) => a.id === id)!;
}

// ------------------------------------------------------------------- posting

export interface PostableDraft {
  id: string;
  kind: "expense" | "income";
  amountMinor: bigint;
  currency: CurrencyCode;
  occurredOn: string;
  categoryId: string;
  financialAccountId: string;
  description: string | null;
  fxRate: string | null;
  channel: string;
}

/**
 * Posts one complete draft as an expense (DR expense / CR account) or income
 * (DR account / CR income). The account line is in the account currency,
 * which must be the draft currency or the base currency.
 */
export async function postCapturedTransaction(tx: DbExecutor, ctx: WorkspaceContext, d: PostableDraft) {
  assertPermission(ctx, "transactions:write");
  const { base } = await workspaceMoneySettings(ctx, tx);
  const [cat] = await tx
    .select({ kind: categories.kind, archivedAt: categories.archivedAt })
    .from(categories)
    .where(and(eq(categories.id, d.categoryId), eq(categories.tenantId, ctx.tenantId)));
  if (!cat || cat.archivedAt) throw invalid("categoryId", "Category not found in this workspace", "not_found");
  if (cat.kind !== d.kind) throw invalid("categoryId", `Choose a ${d.kind} category`, "invalid_category");
  const [acc] = await tx
    .select({ ledgerAccountId: financialAccounts.ledgerAccountId, currency: financialAccounts.currency, archivedAt: financialAccounts.archivedAt })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.id, d.financialAccountId), eq(financialAccounts.tenantId, ctx.tenantId)));
  if (!acc || acc.archivedAt) throw invalid("financialAccountId", "Account not found in this workspace", "not_found");
  if (acc.currency !== d.currency && acc.currency !== base) {
    throw invalid("financialAccountId", `This ${acc.currency} account cannot pay a ${d.currency} amount; choose a ${d.currency} or ${base} account`, "currency_mismatch");
  }
  const { functional, snapshotId } = await functionalOf(tx, ctx, base, d.currency, d.amountMinor, d.fxRate);
  const pnl = await systemLedger(tx, ctx.tenantId, d.kind === "expense" ? "expense" : "income");
  const categoryLine: LineInput = {
    ledgerAccountId: pnl.id,
    direction: d.kind === "expense" ? "debit" : "credit",
    amountMinor: d.amountMinor,
    currency: d.currency,
    functionalMinor: functional,
    snapshotId,
    categoryId: d.categoryId,
  };
  const accountLine: LineInput =
    acc.currency === d.currency
      ? { ledgerAccountId: acc.ledgerAccountId, direction: d.kind === "expense" ? "credit" : "debit", amountMinor: d.amountMinor, currency: d.currency, functionalMinor: functional, snapshotId }
      : { ledgerAccountId: acc.ledgerAccountId, direction: d.kind === "expense" ? "credit" : "debit", amountMinor: functional, currency: base, functionalMinor: functional, snapshotId: null };
  return postTransaction(tx, ctx, {
    kind: d.kind,
    occurredOn: d.occurredOn,
    description: d.description,
    amountMinor: d.amountMinor,
    currency: d.currency,
    sourceType: d.channel.startsWith("whatsapp") ? "whatsapp" : "manual",
    sourceMeta: { channel: d.channel, draftId: d.id },
    idempotencyKey: `draft:${d.id}`,
    lines: [categoryLine, accountLine],
  });
}

/** Voids a posted transaction once, with a reason, by posting a reversing entry (M06-F08). */
export async function voidTransaction(ctx: WorkspaceContext, transactionId: string, reason: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:void");
  return getDb().transaction(async (tx) => {
    const [t] = await tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, transactionId), eq(transactions.tenantId, ctx.tenantId)))
      .for("update");
    if (!t) throw notFound("Transaction not found");
    if (t.status === "void") throw conflict("Transaction is already void");
    if (t.status !== "posted" || t.kind === "opening_balance") throw conflict("Only posted entries can be voided here");
    const [entry] = await tx
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.transactionId, t.id), eq(journalEntries.tenantId, ctx.tenantId), eq(journalEntries.status, "posted"), isNull(journalEntries.reversalOfEntryId)));
    if (!entry) throw conflict("Nothing to reverse");
    const lines = await tx.select().from(journalEntryLines).where(eq(journalEntryLines.journalEntryId, entry.id)).orderBy(asc(journalEntryLines.lineNo));
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: (await workspaceMoneySettings(ctx, tx)).timezone }).format(new Date());
    const [rev] = await tx
      .insert(journalEntries)
      .values({ tenantId: ctx.tenantId, transactionId: t.id, sourceId: t.sourceId, entryDate: today, postedByUserId: ctx.userId, description: `void: ${reason}`.slice(0, 200), reversalOfEntryId: entry.id })
      .returning({ id: journalEntries.id });
    await tx.insert(journalEntryLines).values(
      lines.map((l) => ({
        journalEntryId: rev.id,
        tenantId: ctx.tenantId,
        lineNo: l.lineNo,
        ledgerAccountId: l.ledgerAccountId,
        direction: l.direction === "debit" ? ("credit" as const) : ("debit" as const),
        amountMinor: l.amountMinor,
        currency: l.currency,
        functionalAmountMinor: l.functionalAmountMinor,
        exchangeRateSnapshotId: l.exchangeRateSnapshotId,
        categoryId: l.categoryId,
      })),
    );
    await tx.update(journalEntries).set({ status: "reversed" }).where(eq(journalEntries.id, entry.id));
    await tx
      .update(transactions)
      .set({ status: "void", voidedAt: new Date(), voidReason: reason, version: sql`${transactions.version} + 1`, updatedAt: new Date() })
      .where(eq(transactions.id, t.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "transaction.voided", entityType: "transaction", entityId: t.id, metadata: { reason }, request });
    return { id: t.id, status: "void" as const };
  });
}

// ------------------------------------------------------------------- reading

export interface TransactionRow {
  id: string;
  kind: string;
  status: string;
  date: string;
  description: string | null;
  amountMinor: bigint;
  currency: string;
  categoryId: string | null;
  categoryNameAr: string | null;
  categoryNameEn: string | null;
  accountName: string | null;
  channel: string | null;
}

export async function listTransactions(ctx: WorkspaceContext, opts: { from?: string; to?: string; limit?: number } = {}, db: DbExecutor = getDb()): Promise<TransactionRow[]> {
  assertPermission(ctx, "transactions:read");
  const conds = [eq(transactions.tenantId, ctx.tenantId), inArray(transactions.kind, ["expense", "income"])];
  if (opts.from) conds.push(gte(transactions.occurredAt, new Date(`${opts.from}T00:00:00Z`)));
  if (opts.to) conds.push(lte(transactions.occurredAt, new Date(`${opts.to}T23:59:59Z`)));
  const rows = await db
    .select({ t: transactions, meta: transactionSources.metadata })
    .from(transactions)
    .innerJoin(transactionSources, and(eq(transactionSources.id, transactions.sourceId), eq(transactionSources.tenantId, transactions.tenantId)))
    .where(and(...conds))
    .orderBy(desc(transactions.occurredAt), desc(transactions.createdAt))
    .limit(opts.limit ?? 100);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.t.id);
  const lines = await db
    .select({
      transactionId: journalEntries.transactionId,
      categoryId: journalEntryLines.categoryId,
      catAr: categories.nameAr,
      catEn: categories.nameEn,
      accountName: financialAccounts.name,
    })
    .from(journalEntryLines)
    .innerJoin(journalEntries, and(eq(journalEntries.id, journalEntryLines.journalEntryId), eq(journalEntries.tenantId, journalEntryLines.tenantId)))
    .leftJoin(categories, and(eq(categories.id, journalEntryLines.categoryId), eq(categories.tenantId, journalEntryLines.tenantId)))
    .leftJoin(financialAccounts, and(eq(financialAccounts.ledgerAccountId, journalEntryLines.ledgerAccountId), eq(financialAccounts.tenantId, journalEntryLines.tenantId)))
    .where(and(eq(journalEntryLines.tenantId, ctx.tenantId), inArray(journalEntries.transactionId, ids), isNull(journalEntries.reversalOfEntryId)));
  return rows.map(({ t, meta }) => {
    const mine = lines.filter((l) => l.transactionId === t.id);
    const cat = mine.find((l) => l.categoryId);
    const acc = mine.find((l) => l.accountName);
    return {
      id: t.id,
      kind: t.kind,
      status: t.status,
      date: t.occurredAt.toISOString().slice(0, 10),
      description: t.description,
      amountMinor: t.amountMinor,
      currency: t.currency,
      categoryId: cat?.categoryId ?? null,
      categoryNameAr: cat?.catAr ?? null,
      categoryNameEn: cat?.catEn ?? null,
      accountName: acc?.accountName ?? null,
      channel: (meta as { channel?: string })?.channel ?? null,
    };
  });
}

export interface CategoryTotal {
  categoryId: string;
  parentId: string | null;
  nameAr: string;
  nameEn: string;
  totalMinor: bigint;
  count: number;
}

export interface PeriodSummary {
  from: string;
  to: string;
  currency: string;
  expenseMinor: bigint;
  incomeMinor: bigint;
  netMinor: bigint;
  expenseByCategory: CategoryTotal[];
  incomeByCategory: CategoryTotal[];
  postedCount: number;
}

/**
 * Posted totals for [from, to] (entry dates, inclusive) in the workspace base
 * currency (stored functional amounts). Same counting rule as budgets:
 * finalized, non-reversed entries of posted/reconciled transactions; drafts,
 * void and transfers are excluded.
 */
export async function periodSummary(ctx: WorkspaceContext, from: string, to: string, db: DbExecutor = getDb()): Promise<PeriodSummary> {
  assertPermission(ctx, "reports:read");
  const { base } = await workspaceMoneySettings(ctx, db);
  const rows = await db
    .select({
      cls: ledgerAccounts.accountClass,
      categoryId: journalEntryLines.categoryId,
      parentId: categories.parentId,
      nameAr: categories.nameAr,
      nameEn: categories.nameEn,
      total: sql<string>`sum(case when ${journalEntryLines.direction} = (case when ${ledgerAccounts.accountClass} = 'expense' then 'debit' else 'credit' end)::entry_direction then ${journalEntryLines.functionalAmountMinor} else -${journalEntryLines.functionalAmountMinor} end)::text`,
      count: sql<number>`count(distinct ${transactions.id})::int`,
    })
    .from(journalEntryLines)
    .innerJoin(journalEntries, and(eq(journalEntries.id, journalEntryLines.journalEntryId), eq(journalEntries.tenantId, journalEntryLines.tenantId)))
    .innerJoin(transactions, and(eq(transactions.id, journalEntries.transactionId), eq(transactions.tenantId, journalEntries.tenantId)))
    .innerJoin(ledgerAccounts, and(eq(ledgerAccounts.id, journalEntryLines.ledgerAccountId), eq(ledgerAccounts.tenantId, journalEntryLines.tenantId)))
    .innerJoin(categories, and(eq(categories.id, journalEntryLines.categoryId), eq(categories.tenantId, journalEntryLines.tenantId)))
    .where(
      and(
        eq(journalEntryLines.tenantId, ctx.tenantId),
        eq(journalEntries.status, "posted"),
        isNull(journalEntries.reversalOfEntryId),
        sql`${journalEntries.finalizedAt} is not null`,
        inArray(transactions.status, ["posted", "reconciled"]),
        sql`${transactions.kind} <> 'transfer'`,
        inArray(ledgerAccounts.accountClass, ["expense", "income"]),
        gte(journalEntries.entryDate, from),
        lte(journalEntries.entryDate, to),
      ),
    )
    .groupBy(ledgerAccounts.accountClass, journalEntryLines.categoryId, categories.parentId, categories.nameAr, categories.nameEn);
  const toTotals = (cls: string) =>
    rows
      .filter((r) => r.cls === cls)
      .map((r) => ({ categoryId: r.categoryId!, parentId: r.parentId, nameAr: r.nameAr, nameEn: r.nameEn, totalMinor: BigInt(r.total), count: r.count }))
      .sort((a, b) => (b.totalMinor > a.totalMinor ? 1 : b.totalMinor < a.totalMinor ? -1 : 0));
  const expenseByCategory = toTotals("expense");
  const incomeByCategory = toTotals("income");
  const sum = (xs: CategoryTotal[]) => xs.reduce((s, x) => s + x.totalMinor, 0n);
  const [cnt] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(transactions)
    .where(
      and(
        eq(transactions.tenantId, ctx.tenantId),
        inArray(transactions.status, ["posted", "reconciled"]),
        inArray(transactions.kind, ["expense", "income"]),
        gte(transactions.occurredAt, new Date(`${from}T00:00:00Z`)),
        lte(transactions.occurredAt, new Date(`${to}T23:59:59Z`)),
      ),
    );
  const expenseMinor = sum(expenseByCategory);
  const incomeMinor = sum(incomeByCategory);
  return { from, to, currency: base, expenseMinor, incomeMinor, netMinor: incomeMinor - expenseMinor, expenseByCategory, incomeByCategory, postedCount: cnt?.n ?? 0 };
}
