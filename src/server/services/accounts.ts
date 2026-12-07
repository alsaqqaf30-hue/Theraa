import "server-only";
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { accountReconciliations, financialAccounts, ledgerAccounts, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { ensureCategory } from "./loans";
import { buildCaptureLines, nextCode, parseAmountMinor, postTransaction, systemLedger } from "./ledger";

/**
 * Money accounts (M05) beyond create/list (ledger.ts).
 *
 *  Debit card (F03)     a card record linked to a bank account. It has no balance of its own; posting with the
 *                       card posts to the bank's ledger account (ledger.accountForPosting), so the bank moves once.
 *  Pending (F07)        a posted transaction can be flagged pending; clearing flips the flag, nothing is re-posted.
 *                       cleared = finalized lines of non-pending transactions; pending = flagged ones;
 *                       projected = cleared + pending + saved drafts on the account.
 *  Reconciliation (F08) statement closing balance vs the recorded cleared balance on the statement date.
 *                       Difference 0 closes it: the date is recorded and the covered transactions become
 *                       "reconciled" (no longer editable or voidable). A difference can be booked as an adjustment.
 *  History (F09)        dated changes with a running balance; a later entry never changes an earlier balance.
 *  Archive (F10)        hides the account from new-entry pickers; its ledger history and reports stay.
 *  Order (F11)          group label and display order only; balances are untouched.
 */

const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function loadAccount(db: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [a] = await db.select().from(financialAccounts).where(and(eq(financialAccounts.id, id), eq(financialAccounts.tenantId, ctx.tenantId)));
  if (!a) throw notFound("Account not found");
  return a;
}
const sign = (kind: string) => (kind === "credit_card" ? -1n : 1n);

function lastFour(v: string | null | undefined) {
  const m = v?.trim() || null;
  if (m && !/^\d{4}$/.test(m)) throw invalid("maskedIdentifier", "Enter the last four digits only, never the full number", "last_four_only");
  return m;
}

// ------------------------------------------------------------------ F03 debit cards

export async function createDebitCard(ctx: WorkspaceContext, input: { name: string; linkedAccountId: string; maskedIdentifier?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  const name = input.name.trim();
  if (!name) throw invalid("name", "Enter a name", "required");
  const masked = lastFour(input.maskedIdentifier);
  return getDb().transaction(async (tx) => {
    const bank = await loadAccount(tx, ctx, input.linkedAccountId);
    if (bank.archivedAt || !["bank_current", "bank_savings"].includes(bank.kind)) throw invalid("linkedAccountId", "Link the card to a bank account", "not_bank");
    // The schema needs a ledger account per money account; the card's own one never receives lines.
    const parent = await systemLedger(tx, ctx.tenantId, "cash_and_bank");
    const code = await nextCode(tx, ctx.tenantId, "11");
    const [la] = await tx
      .insert(ledgerAccounts)
      .values({ tenantId: ctx.tenantId, code, nameAr: `${name} (يُرحَّل على ${bank.name})`, nameEn: `${name} (posts to ${bank.name})`, accountClass: "asset", parentId: parent.id, currency: bank.currency })
      .returning({ id: ledgerAccounts.id });
    const [c] = await tx
      .insert(financialAccounts)
      .values({ tenantId: ctx.tenantId, ledgerAccountId: la.id, kind: "debit_card", name, currency: bank.currency, institutionName: bank.institutionName, maskedIdentifier: masked, linkedAccountId: bank.id, groupLabel: bank.groupLabel, createdByUserId: ctx.userId })
      .returning({ id: financialAccounts.id });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "account.debit_card_created", entityType: "financial_account", entityId: c.id, after: { linkedAccountId: bank.id }, request });
    return { id: c.id };
  });
}

// ------------------------------------------------------------------ F01 / F10 / F11 details, archive, order

export async function updateAccount(ctx: WorkspaceContext, id: string, input: { name?: string; institutionName?: string | null; maskedIdentifier?: string | null; groupLabel?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  await getDb().transaction(async (tx) => {
    const a = await loadAccount(tx, ctx, id);
    const patch: Partial<typeof financialAccounts.$inferInsert> = { updatedAt: new Date(), version: a.version + 1 };
    if (input.name !== undefined) {
      if (!input.name.trim()) throw invalid("name", "Enter a name", "required");
      patch.name = input.name.trim().slice(0, 120);
    }
    if (input.institutionName !== undefined) patch.institutionName = input.institutionName?.trim().slice(0, 120) || null;
    if (input.maskedIdentifier !== undefined) patch.maskedIdentifier = lastFour(input.maskedIdentifier);
    if (input.groupLabel !== undefined) patch.groupLabel = input.groupLabel?.trim().slice(0, 60) || null;
    await tx.update(financialAccounts).set(patch).where(eq(financialAccounts.id, id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "account.updated", entityType: "financial_account", entityId: id, before: { name: a.name, groupLabel: a.groupLabel }, after: input, request });
  });
}

/** Sets the display order to the given sequence of ids (others keep theirs, after these). */
export async function reorderAccounts(ctx: WorkspaceContext, ids: string[], request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  if (new Set(ids).size !== ids.length) throw invalid("ids", "Each account once");
  await getDb().transaction(async (tx) => {
    const rows = await tx.select({ id: financialAccounts.id }).from(financialAccounts).where(eq(financialAccounts.tenantId, ctx.tenantId));
    const mine = new Set(rows.map((r) => r.id));
    if (ids.some((x) => !mine.has(x))) throw invalid("ids", "Account not found in this workspace", "not_found");
    for (const [i, x] of ids.entries()) await tx.update(financialAccounts).set({ displayOrder: i + 1 }).where(eq(financialAccounts.id, x));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "account.reordered", entityType: "workspace", entityId: ctx.tenantId, after: { ids }, request });
  });
}

/** Moves one account up or down among the active accounts. */
export async function moveAccount(ctx: WorkspaceContext, id: string, direction: "up" | "down", request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  const rows = await getDb()
    .select({ id: financialAccounts.id })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.tenantId, ctx.tenantId), sql`${financialAccounts.archivedAt} is null`))
    .orderBy(asc(financialAccounts.displayOrder), asc(financialAccounts.createdAt));
  const ids = rows.map((r) => r.id);
  const i = ids.indexOf(id);
  if (i < 0) throw notFound("Account not found");
  const j = direction === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= ids.length) return ids;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  await reorderAccounts(ctx, ids, request);
  return ids;
}

export async function setArchived(ctx: WorkspaceContext, id: string, archived: boolean, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  await getDb().transaction(async (tx) => {
    const a = await loadAccount(tx, ctx, id);
    if (!archived && a.kind === "debit_card" && a.linkedAccountId) {
      const bank = await loadAccount(tx, ctx, a.linkedAccountId);
      if (bank.archivedAt) throw conflict("Restore the linked bank account first");
    }
    await tx.update(financialAccounts).set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() }).where(eq(financialAccounts.id, id));
    // Cards follow their bank into the archive.
    if (archived) await tx.update(financialAccounts).set({ archivedAt: new Date() }).where(and(eq(financialAccounts.tenantId, ctx.tenantId), eq(financialAccounts.linkedAccountId, id)));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: archived ? "account.archived" : "account.restored", entityType: "financial_account", entityId: id, request });
  });
}

export async function listArchivedAccounts(ctx: WorkspaceContext) {
  assertPermission(ctx, "accounts:read");
  const rows = await getDb()
    .select({ id: financialAccounts.id, name: financialAccounts.name, kind: financialAccounts.kind, currency: financialAccounts.currency })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.tenantId, ctx.tenantId), isNotNull(financialAccounts.archivedAt)))
    .orderBy(asc(financialAccounts.name));
  return rows;
}

// ------------------------------------------------------------------ F07 pending / cleared

export async function setPending(ctx: WorkspaceContext, transactionId: string, pending: boolean, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const [t] = await tx.select().from(transactions).where(and(eq(transactions.id, transactionId), eq(transactions.tenantId, ctx.tenantId))).for("update");
    if (!t) throw notFound("Transaction not found");
    if (t.status !== "posted") throw conflict(t.status === "reconciled" ? "A reconciled entry is already cleared" : "Only posted entries can be pending");
    if (t.kind === "opening_balance" || t.kind === "adjustment") throw conflict("Opening balances and adjustments are always cleared");
    if (t.pending === pending) return;
    await tx.update(transactions).set({ pending, updatedAt: new Date() }).where(eq(transactions.id, transactionId));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: pending ? "transaction.marked_pending" : "transaction.cleared", entityType: "transaction", entityId: transactionId, request });
  });
}

async function postsTo(db: DbExecutor, ctx: WorkspaceContext, id: string) {
  const a = await loadAccount(db, ctx, id);
  if (a.kind === "debit_card") throw invalid("accountId", "A debit card has no balance of its own; open its bank account", "debit_card");
  return a;
}

async function balanceParts(db: DbExecutor, ctx: WorkspaceContext, ledgerAccountId: string, asOf: string | null) {
  const rows = (await db.execute(sql`
    select coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end) filter (where not t.pending), 0)::text as cleared,
           coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end) filter (where t.pending), 0)::text as pending
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    where l.tenant_id = ${ctx.tenantId} and l.ledger_account_id = ${ledgerAccountId} and e.finalized_at is not null
      ${asOf ? sql`and e.entry_date <= ${asOf}` : sql``}`)) as unknown as { cleared: string; pending: string }[];
  return { cleared: BigInt(rows[0]?.cleared ?? "0"), pending: BigInt(rows[0]?.pending ?? "0") };
}

export async function accountBalances(ctx: WorkspaceContext, id: string) {
  assertPermission(ctx, "reports:read");
  const db = getDb();
  const a = await postsTo(db, ctx, id);
  const s = sign(a.kind);
  const { cleared, pending } = await balanceParts(db, ctx, a.ledgerAccountId, null);
  const [d] = (await db.execute(sql`
    select coalesce(sum(case when kind = 'income' then amount_minor else -amount_minor end), 0)::text as net
    from capture_drafts where tenant_id = ${ctx.tenantId} and status = 'draft' and amount_minor is not null
      and currency = ${a.currency} and financial_account_id in (select id from financial_accounts where tenant_id = ${ctx.tenantId} and (id = ${id} or linked_account_id = ${id}))`)) as unknown as { net: string }[];
  // Drafts are written from the user's side: income adds, expense subtracts (for a card, owed moves the other way).
  const drafts = BigInt(d?.net ?? "0") * (a.kind === "credit_card" ? -1n : 1n);
  const c = cleared * s;
  const p = pending * s;
  return { accountId: id, currency: a.currency, cleared: dec(c, a.currency), pending: dec(p, a.currency), drafts: dec(drafts, a.currency), projected: dec(c + p + drafts, a.currency), clearedMinor: c, pendingMinor: p };
}

// ------------------------------------------------------------------ F09 balance history

export async function balanceHistory(ctx: WorkspaceContext, id: string, from: string, to: string) {
  assertPermission(ctx, "reports:read");
  if (!DATE.test(from) || !DATE.test(to) || from > to) throw invalid("from", "Choose a valid period");
  const db = getDb();
  const a = await postsTo(db, ctx, id);
  const s = sign(a.kind);
  const [o] = (await db.execute(sql`
    select coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as v
    from journal_entry_lines l join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    where l.tenant_id = ${ctx.tenantId} and l.ledger_account_id = ${a.ledgerAccountId} and e.finalized_at is not null and e.entry_date < ${from}`)) as unknown as { v: string }[];
  const rows = (await db.execute(sql`
    select e.entry_date::text as date, t.id as transaction_id, t.kind, t.status, t.pending, t.description, e.reversal_of_entry_id is not null as reversal,
      sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end)::text as change, min(e.finalized_at) as at
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    where l.tenant_id = ${ctx.tenantId} and l.ledger_account_id = ${a.ledgerAccountId} and e.finalized_at is not null
      and e.entry_date >= ${from} and e.entry_date <= ${to}
    group by e.id, e.entry_date, t.id, t.kind, t.status, t.pending, t.description, e.reversal_of_entry_id
    order by e.entry_date, min(e.finalized_at), t.id`)) as unknown as { date: string; transaction_id: string; kind: string; status: string; pending: boolean; description: string | null; reversal: boolean; change: string }[];
  let running = BigInt(o?.v ?? "0") * s;
  const opening = running;
  const items = rows.map((r) => {
    const change = BigInt(r.change) * s;
    running += change;
    return { date: r.date, transactionId: r.transaction_id, kind: r.kind, status: r.status, pending: r.pending, reversal: r.reversal, description: r.description, change: dec(change, a.currency), balance: dec(running, a.currency) };
  });
  return { accountId: id, currency: a.currency, from, to, opening: dec(opening, a.currency), closing: dec(running, a.currency), items };
}

// ------------------------------------------------------------------ F08 reconciliation

export async function reconcile(
  ctx: WorkspaceContext,
  id: string,
  input: { statementDate: string; statementBalance: string; adjust?: boolean; fxRate?: string | null },
  request?: RequestMeta,
) {
  assertPermission(ctx, "transactions:post");
  assertPermission(ctx, "reports:read");
  if (!DATE.test(input.statementDate)) throw invalid("statementDate", "Use YYYY-MM-DD");
  const recId = await getDb().transaction(async (tx) => {
    const a = await postsTo(tx, ctx, id);
    if (a.archivedAt) throw conflict("Restore the account before reconciling it");
    await tx.execute(sql`select id from financial_accounts where id = ${id} for update`);
    const cur = a.currency as CurrencyCode;
    const s = sign(a.kind);
    const stmt = parseAmountMinor(input.statementBalance.replace(/^-/, ""), cur, "statementBalance") * (input.statementBalance.trim().startsWith("-") ? -1n : 1n);
    let recorded = (await balanceParts(tx, ctx, a.ledgerAccountId, input.statementDate)).cleared * s;
    let diff = stmt - recorded;
    let adjustmentId: string | null = null;
    if (diff !== 0n && input.adjust) {
      // Statement shows less money (or more owed) than recorded → expense; otherwise income.
      const lessMoney = a.kind === "credit_card" ? diff > 0n : diff < 0n;
      const kind = lessMoney ? "expense" : "income";
      const amount = diff < 0n ? -diff : diff;
      const categoryId = lessMoney
        ? await ensureCategory(tx, ctx.tenantId, "reconciliation_shortfall", "expense", "فرق مطابقة (نقص)", "Reconciliation difference (short)")
        : await ensureCategory(tx, ctx.tenantId, "reconciliation_surplus", "income", "فرق مطابقة (زيادة)", "Reconciliation difference (over)");
      const lines = await buildCaptureLines(tx, ctx, { kind, amountMinor: amount, currency: cur, categoryId, financialAccountId: id, fxRate: input.fxRate ?? null });
      const p = await postTransaction(tx, ctx, {
        kind: "adjustment", occurredOn: input.statementDate, description: `تسوية مطابقة كشف ${a.name}`.slice(0, 200), amountMinor: amount, currency: cur,
        sourceType: "manual", sourceMeta: { reconciliation: true, accountId: id }, idempotencyKey: `recon-adj:${crypto.randomUUID()}`, lines,
      });
      adjustmentId = p.transactionId;
      recorded += a.kind === "credit_card" ? (lessMoney ? amount : -amount) : lessMoney ? -amount : amount;
      diff = stmt - recorded;
    }
    const closed = diff === 0n;
    const [r] = await tx
      .insert(accountReconciliations)
      .values({ tenantId: ctx.tenantId, financialAccountId: id, statementDate: input.statementDate, statementBalanceMinor: stmt, recordedBalanceMinor: recorded, differenceMinor: diff, status: closed ? "closed" : "open", adjustmentTransactionId: adjustmentId, reconciledAt: closed ? new Date() : null, createdByUserId: ctx.userId })
      .returning({ id: accountReconciliations.id });
    if (closed) {
      await tx.execute(sql`
        update transactions t set status = 'reconciled', updated_at = now()
        where t.tenant_id = ${ctx.tenantId} and t.status = 'posted' and not t.pending
          and exists (select 1 from journal_entries e join journal_entry_lines l on l.journal_entry_id = e.id and l.tenant_id = e.tenant_id
                      where e.transaction_id = t.id and e.tenant_id = t.tenant_id and e.finalized_at is not null
                        and l.ledger_account_id = ${a.ledgerAccountId} and e.entry_date <= ${input.statementDate})`);
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: closed ? "account.reconciled" : "account.reconciliation_difference", entityType: "financial_account", entityId: id, after: { statementDate: input.statementDate, statementBalance: input.statementBalance, difference: dec(diff, cur) }, request });
    return r.id;
  });
  return (await listReconciliations(ctx, id)).find((x) => x.id === recId)!;
}

export async function listReconciliations(ctx: WorkspaceContext, id: string) {
  assertPermission(ctx, "reports:read");
  const a = await loadAccount(getDb(), ctx, id);
  const rows = await getDb()
    .select()
    .from(accountReconciliations)
    .where(and(eq(accountReconciliations.tenantId, ctx.tenantId), eq(accountReconciliations.financialAccountId, id)))
    .orderBy(desc(accountReconciliations.createdAt));
  return rows.map((r) => ({
    id: r.id, statementDate: r.statementDate, statementBalance: dec(r.statementBalanceMinor, a.currency), recorded: dec(r.recordedBalanceMinor, a.currency),
    difference: dec(r.differenceMinor, a.currency), status: r.status as "open" | "closed", reconciledAt: r.reconciledAt?.toISOString() ?? null, adjustmentTransactionId: r.adjustmentTransactionId,
  }));
}
