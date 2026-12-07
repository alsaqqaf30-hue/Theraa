import "server-only";
import { and, asc, eq, gte, inArray, isNull, like, lte, sql } from "drizzle-orm";
import { DecimalFormatError, Money, PrecisionError, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { convert } from "@/lib/money/exchange";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import {
  businessSettings,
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
export const ACCOUNT_KINDS = ["bank_current", "bank_savings", "cash_wallet", "digital_wallet", "credit_card", "investment"] as const;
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

export async function systemLedger(tx: DbExecutor, tenantId: string, key: string) {
  const [row] = await tx
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code })
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.tenantId, tenantId), eq(ledgerAccounts.systemKey, key)));
  if (!row) throw new Error(`system ledger account ${key} missing`);
  return row;
}

/** Converts `amountMinor` of `currency` into the base currency, writing a manual FX snapshot when needed. */
export async function functionalOf(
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

export interface LineInput {
  ledgerAccountId: string;
  direction: "debit" | "credit";
  amountMinor: bigint;
  currency: string;
  functionalMinor: bigint;
  snapshotId: string | null;
  categoryId?: string | null;
}

export interface PostInput {
  kind: "expense" | "income" | "opening_balance" | "transfer" | "refund" | "loan_disbursement" | "loan_repayment" | "adjustment" | "owner_contribution" | "owner_withdrawal" | "reimbursement";
  occurredOn: string;
  description: string | null;
  amountMinor: bigint;
  currency: string;
  sourceType: "manual" | "opening_balance" | "whatsapp" | "import_file";
  sourceMeta: Record<string, unknown>;
  idempotencyKey: string;
  lines: LineInput[];
  reversesTransactionId?: string | null;
}

/**
 * Rounding across several foreign-currency lines can leave the functional
 * (base-currency) sides a few fils apart. The difference is booked explicitly
 * to FX gain/loss in the base currency, never hidden in another line.
 */
export async function balanceWithFx(tx: DbExecutor, ctx: WorkspaceContext, base: string, lines: LineInput[]): Promise<LineInput[]> {
  let diff = 0n;
  for (const l of lines) diff += l.direction === "debit" ? l.functionalMinor : -l.functionalMinor;
  if (diff === 0n) return lines;
  const key = diff < 0n ? "fx_loss" : "fx_gain";
  const acct = await systemLedger(tx, ctx.tenantId, key);
  const amt = diff < 0n ? -diff : diff;
  return [...lines, { ledgerAccountId: acct.id, direction: diff < 0n ? "debit" : "credit", amountMinor: amt, currency: base, functionalMinor: amt, snapshotId: null }];
}

/**
 * M03-F16 period lock: nothing is posted on or before a business's locked-through
 * date unless the member holds `periods:manage` (owner/admin by default).
 * Every journal entry, including reversals, goes through here.
 */
export async function assertPeriodOpen(tx: DbExecutor, ctx: WorkspaceContext, date: string) {
  if (ctx.permissions.has("periods:manage")) return;
  const [s] = await tx.select({ lockedThrough: businessSettings.lockedThrough }).from(businessSettings).where(eq(businessSettings.tenantId, ctx.tenantId));
  if (s?.lockedThrough && date <= s.lockedThrough) throw conflict(`The period up to ${s.lockedThrough} is locked`);
}

/** Inserts one journal entry (header + lines) for an existing transaction. */
export async function insertEntry(
  tx: DbExecutor,
  ctx: WorkspaceContext,
  e: { transactionId: string; sourceId: string; date: string; description: string | null; lines: LineInput[]; reversalOfEntryId?: string | null },
) {
  await assertPeriodOpen(tx, ctx, e.date);
  const [je] = await tx
    .insert(journalEntries)
    .values({ tenantId: ctx.tenantId, transactionId: e.transactionId, sourceId: e.sourceId, entryDate: e.date, postedByUserId: ctx.userId, description: e.description?.slice(0, 200) ?? null, reversalOfEntryId: e.reversalOfEntryId ?? null })
    .returning({ id: journalEntries.id });
  await tx.insert(journalEntryLines).values(
    e.lines.map((l, i) => ({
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
  return je.id;
}

/** Writes source + posted transaction + balanced journal entry. The DB re-validates balance and FX at COMMIT. */
export async function postTransaction(tx: DbExecutor, ctx: WorkspaceContext, p: PostInput) {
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
      reversesTransactionId: p.reversesTransactionId ?? null,
      createdByUserId: ctx.userId,
    })
    .returning({ id: transactions.id });
  const journalEntryId = await insertEntry(tx, ctx, { transactionId: t.id, sourceId: src.id, date: p.occurredOn, description: p.description, lines: p.lines });
  return { transactionId: t.id, journalEntryId };
}

/** Posts the mirror image of `entryId` and marks it reversed (used by void and edit). */
export async function reverseEntry(tx: DbExecutor, ctx: WorkspaceContext, t: { id: string; sourceId: string }, entryId: string, date: string, description: string) {
  const lines = await tx.select().from(journalEntryLines).where(eq(journalEntryLines.journalEntryId, entryId)).orderBy(asc(journalEntryLines.lineNo));
  await insertEntry(tx, ctx, {
    transactionId: t.id,
    sourceId: t.sourceId,
    date,
    description,
    reversalOfEntryId: entryId,
    lines: lines.map((l) => ({
      ledgerAccountId: l.ledgerAccountId,
      direction: l.direction === "debit" ? "credit" : "debit",
      amountMinor: l.amountMinor,
      currency: l.currency,
      functionalMinor: l.functionalAmountMinor,
      snapshotId: l.exchangeRateSnapshotId,
      categoryId: l.categoryId,
    })),
  });
  await tx.update(journalEntries).set({ status: "reversed" }).where(eq(journalEntries.id, entryId));
}

/** The one live (posted, not a reversal) entry of a transaction. */
export async function liveEntry(tx: DbExecutor, ctx: WorkspaceContext, transactionId: string) {
  const [entry] = await tx
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.transactionId, transactionId), eq(journalEntries.tenantId, ctx.tenantId), eq(journalEntries.status, "posted"), isNull(journalEntries.reversalOfEntryId)));
  return entry ?? null;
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
  /** Last four digits only (M05-F01). */
  maskedIdentifier?: string | null;
}

export interface AccountView {
  id: string;
  kind: string;
  name: string;
  currency: string;
  institutionName: string | null;
  isLiability: boolean;
  /**
   * Asset: money held. Liability: amount owed. In the account currency, minor
   * units. `null` for members without `reports:read` (staff contributor,
   * M24-F05): they can pick an account for a draft but never see its balance.
   */
  balanceMinor: bigint | null;
  maskedIdentifier: string | null;
  groupLabel: string | null;
  /** Debit cards: the bank account they post to (M05-F03). */
  linkedAccountId: string | null;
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
  const showBalance = ctx.permissions.has("reports:read");
  return rows.map(({ a, net }) => {
    const liab = LIABILITY_KINDS.has(a.kind);
    return {
      id: a.id,
      kind: a.kind,
      name: a.name,
      currency: a.currency,
      institutionName: a.institutionName,
      isLiability: liab,
      // A debit card has no balance of its own: purchases move the linked bank account.
      balanceMinor: !showBalance || a.kind === "debit_card" ? null : liab ? -BigInt(net) : BigInt(net),
      maskedIdentifier: a.maskedIdentifier,
      groupLabel: a.groupLabel,
      linkedAccountId: a.linkedAccountId,
    };
  });
}

export async function nextCode(tx: DbExecutor, tenantId: string, prefix: string) {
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
  const masked = input.maskedIdentifier?.trim() || null;
  if (masked && !/^\d{4}$/.test(masked)) throw invalid("maskedIdentifier", "Enter the last four digits only, never the full number", "last_four_only");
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
        maskedIdentifier: masked,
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
  /** Single category, or `splits` (minor units in `currency`, summing to amountMinor). */
  categoryId: string | null;
  splits?: { categoryId: string; amountMinor: bigint }[] | null;
  financialAccountId: string;
  description: string | null;
  fxRate: string | null;
  channel: string;
}

async function assertCategory(tx: DbExecutor, ctx: WorkspaceContext, categoryId: string, kind: "expense" | "income", path = "categoryId") {
  const [cat] = await tx
    .select({ kind: categories.kind, archivedAt: categories.archivedAt })
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.tenantId, ctx.tenantId)));
  if (!cat || cat.archivedAt) throw invalid(path, "Category not found in this workspace", "not_found");
  if (cat.kind !== kind) throw invalid(path, `Choose a ${kind} category`, "invalid_category");
}

export interface PostingAccount {
  id: string;
  ledgerAccountId: string;
  currency: string;
  archivedAt: Date | null;
  name: string;
  kind: string;
  linkedAccountId: string | null;
  /** The account whose ledger moves (the linked bank for a debit card). */
  postsToAccountId: string;
}

export async function accountForPosting(tx: DbExecutor, ctx: WorkspaceContext, id: string, path = "financialAccountId"): Promise<PostingAccount> {
  const [acc] = await tx
    .select({ id: financialAccounts.id, ledgerAccountId: financialAccounts.ledgerAccountId, currency: financialAccounts.currency, archivedAt: financialAccounts.archivedAt, name: financialAccounts.name, kind: financialAccounts.kind, linkedAccountId: financialAccounts.linkedAccountId })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.id, id), eq(financialAccounts.tenantId, ctx.tenantId)));
  if (!acc || acc.archivedAt) throw invalid(path, "Account not found in this workspace", "not_found");
  if (acc.kind === "debit_card") {
    // M05-F03: a debit card posts to its linked bank account, so the bank balance moves once.
    if (!acc.linkedAccountId) throw invalid(path, "This debit card is not linked to a bank account", "not_linked");
    const bank: PostingAccount = await accountForPosting(tx, ctx, acc.linkedAccountId, path);
    return { ...bank, id: acc.id, name: acc.name, kind: acc.kind, postsToAccountId: bank.id };
  }
  return { ...acc, postsToAccountId: acc.id };
}

/**
 * Journal lines for an expense (DR expense per category / CR account) or an
 * income (DR account / CR income per category). The account line is in the
 * account currency, which must be the entry currency or the base currency.
 */
export async function buildCaptureLines(tx: DbExecutor, ctx: WorkspaceContext, d: Omit<PostableDraft, "id" | "channel" | "occurredOn" | "description">) {
  const { base } = await workspaceMoneySettings(ctx, tx);
  const parts = d.splits && d.splits.length > 0 ? d.splits : d.categoryId ? [{ categoryId: d.categoryId, amountMinor: d.amountMinor }] : [];
  if (parts.length === 0) throw invalid("categoryId", "category is required to post", "missing");
  if (parts.length > 20) throw invalid("splits", "At most 20 split lines", "too_big");
  const total = parts.reduce((a, p) => a + p.amountMinor, 0n);
  if (total !== d.amountMinor) throw invalid("splits", "Split amounts must add up to the total", "split_mismatch");
  if (parts.some((p) => p.amountMinor <= 0n)) throw invalid("splits", "Each split must be positive", "too_small");
  for (const p of parts) await assertCategory(tx, ctx, p.categoryId, d.kind, parts.length > 1 ? "splits" : "categoryId");
  const acc = await accountForPosting(tx, ctx, d.financialAccountId);
  if (acc.currency !== d.currency && acc.currency !== base) {
    throw invalid("financialAccountId", `This ${acc.currency} account cannot pay a ${d.currency} amount; choose a ${d.currency} or ${base} account`, "currency_mismatch");
  }
  const total$ = await functionalOf(tx, ctx, base, d.currency, d.amountMinor, d.fxRate);
  const pnl = await systemLedger(tx, ctx.tenantId, d.kind === "expense" ? "expense" : "income");
  const catSide = d.kind === "expense" ? "debit" : "credit";
  const accSide = d.kind === "expense" ? "credit" : "debit";
  const lines: LineInput[] = parts.map((p) => ({
    ledgerAccountId: pnl.id,
    direction: catSide,
    amountMinor: p.amountMinor,
    currency: d.currency,
    functionalMinor: d.currency === base ? p.amountMinor : convert(Money.ofMinor(p.amountMinor, d.currency), base, d.fxRate!).amountMinor,
    snapshotId: total$.snapshotId,
    categoryId: p.categoryId,
  }));
  lines.push(
    acc.currency === d.currency
      ? { ledgerAccountId: acc.ledgerAccountId, direction: accSide, amountMinor: d.amountMinor, currency: d.currency, functionalMinor: total$.functional, snapshotId: total$.snapshotId }
      : { ledgerAccountId: acc.ledgerAccountId, direction: accSide, amountMinor: total$.functional, currency: base, functionalMinor: total$.functional, snapshotId: null },
  );
  return balanceWithFx(tx, ctx, base, lines);
}

/** Posts one complete draft (single category or split, M06-F05). */
export async function postCapturedTransaction(tx: DbExecutor, ctx: WorkspaceContext, d: PostableDraft) {
  assertPermission(ctx, "transactions:post");
  const lines = await buildCaptureLines(tx, ctx, d);
  return postTransaction(tx, ctx, {
    kind: d.kind,
    occurredOn: d.occurredOn,
    description: d.description,
    amountMinor: d.amountMinor,
    currency: d.currency,
    sourceType: d.channel.startsWith("whatsapp") ? "whatsapp" : "manual",
    sourceMeta: { channel: d.channel, draftId: d.id },
    idempotencyKey: `draft:${d.id}`,
    lines,
  });
}

const todayOf = async (ctx: WorkspaceContext, tx: DbExecutor) => new Intl.DateTimeFormat("en-CA", { timeZone: (await workspaceMoneySettings(ctx, tx)).timezone }).format(new Date());

async function lockTxn(tx: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [t] = await tx.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.tenantId, ctx.tenantId))).for("update");
  if (!t) throw notFound("Transaction not found");
  return t;
}

/** Voids a posted transaction once, with a reason, by posting a reversing entry (M06-F08). */
export async function voidTransaction(ctx: WorkspaceContext, transactionId: string, reason: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:void");
  return getDb().transaction(async (tx) => {
    const t = await lockTxn(tx, ctx, transactionId);
    if (t.status === "void") throw conflict("Transaction is already void");
    if (t.status !== "posted" || t.kind === "opening_balance") throw conflict("Only posted entries can be voided here");
    const [refund] = await tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.tenantId, ctx.tenantId), eq(transactions.reversesTransactionId, t.id), eq(transactions.kind, "refund"), inArray(transactions.status, ["posted", "reconciled"])))
      .limit(1);
    if (refund) throw conflict("Void the refunds of this expense first");
    const entry = await liveEntry(tx, ctx, t.id);
    if (!entry) throw conflict("Nothing to reverse");
    await reverseEntry(tx, ctx, t, entry.id, await todayOf(ctx, tx), `void: ${reason}`);
    await tx
      .update(transactions)
      .set({ status: "void", voidedAt: new Date(), voidReason: reason, version: sql`${transactions.version} + 1`, updatedAt: new Date() })
      .where(eq(transactions.id, t.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "transaction.voided", entityType: "transaction", entityId: t.id, metadata: { reason }, request });
    return { id: t.id, status: "void" as const };
  });
}

export { lockTxn, todayOf, assertCategory };

// ------------------------------------------------------------------- reading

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
