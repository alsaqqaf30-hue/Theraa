import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { categories, givingTargets, personalReceivablePayments, personalReceivables, personalRecipients, transactionRecipients, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { bnplDueBetween } from "./bnpl";
import { accountForPosting, listAccounts, parseAmountMinor, postTransaction, systemLedger, workspaceMoneySettings } from "./ledger";
import { line, dueInstallmentsBetween } from "./loans";
import { monthsInRange, pctChange, ratio } from "./reports";

/**
 * Personal finance (M02). Figures use the report rule: posted/reconciled
 * transactions, finalized non-reversal entries, stored base-currency amounts,
 * transfers excluded, income/expense lines only.
 *
 *  Income sources (F03)      income lines grouped by top-level income category (salary, freelance, rental, project…).
 *  Spending classes (F05)    each expense line takes its category's class, else its parent's, else "unclassified";
 *                            essential + discretionary + unclassified = expense total.
 *  Family support (F04)      a transaction can carry one recipient; report = expense lines of those transactions.
 *  Paid on behalf (F07)      DR 1900 reimbursements receivable / CR bank. Repayment DR bank / CR 1900.
 *                            Neither is income or expense; partial repayments allowed, over-repayment refused.
 *  Giving (F08)              expense lines in the "charity" category and its sub-categories for the calendar year.
 *  Health snapshot (F10)     baseline = average monthly expense over the last 3 full months (N/A if all zero);
 *                            emergency coverage = cash in base-currency money accounts ÷ baseline (months);
 *                            debt burden = borrowed-loan + BNPL instalments due in the next 30 days ÷ average monthly income (N/A if no income);
 *                            spending trend = last 3 full months vs the 3 before (% change, N/A if no earlier spending).
 */

const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const LIVE = ["posted", "reconciled"] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const roundDiv = (a: bigint, b: bigint) => (b === 0n ? 0n : a >= 0n ? (a * 2n + b) / (2n * b) : -((-a * 2n + b) / (2n * b)));

function assertPersonal(ctx: WorkspaceContext) {
  if (ctx.kind !== "personal") throw conflict("Available in the personal workspace only");
}
function range(from: string, to: string) {
  if (!DATE.test(from) || !DATE.test(to)) throw invalid("from", "Use YYYY-MM-DD dates");
  if (from > to) throw invalid("from", "The start date must be on or before the end date");
}

interface PLine {
  transactionId: string;
  date: string;
  cls: "income" | "expense";
  categoryId: string;
  minor: bigint;
}

async function plines(ctx: WorkspaceContext, from: string, to: string, db: DbExecutor = getDb()): Promise<PLine[]> {
  const rows = (await db.execute(sql`
    select t.id as transaction_id, e.entry_date::text as date, la.account_class as cls, l.category_id,
      sum(case when l.direction = (case when la.account_class = 'expense' then 'debit' else 'credit' end)::entry_direction then l.functional_amount_minor else -l.functional_amount_minor end)::text as total
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    join ledger_accounts la on la.id = l.ledger_account_id and la.tenant_id = l.tenant_id
    where l.tenant_id = ${ctx.tenantId} and e.status = 'posted' and e.reversal_of_entry_id is null and e.finalized_at is not null
      and t.status in ('posted', 'reconciled') and t.kind <> 'transfer' and la.account_class in ('expense', 'income')
      and l.category_id is not null and e.entry_date >= ${from} and e.entry_date <= ${to}
    group by t.id, e.entry_date, la.account_class, l.category_id`)) as unknown as { transaction_id: string; date: string; cls: "income" | "expense"; category_id: string; total: string }[];
  return rows.map((r) => ({ transactionId: r.transaction_id, date: r.date, cls: r.cls, categoryId: r.category_id, minor: BigInt(r.total) }));
}

async function categoryMap(ctx: WorkspaceContext, db: DbExecutor = getDb()) {
  const rows = await db
    .select({ id: categories.id, parentId: categories.parentId, nameAr: categories.nameAr, nameEn: categories.nameEn, systemKey: categories.systemKey, spendingClass: categories.spendingClass, kind: categories.kind })
    .from(categories)
    .where(eq(categories.tenantId, ctx.tenantId));
  return new Map(rows.map((r) => [r.id, r]));
}

// ------------------------------------------------------------------ F02 / F05 category edits

export async function updateCategory(ctx: WorkspaceContext, id: string, input: { nameAr?: string; nameEn?: string; spendingClass?: "essential" | "discretionary" | null }, request?: RequestMeta) {
  assertPermission(ctx, "categories:write");
  return getDb().transaction(async (tx) => {
    const [c] = await tx.select().from(categories).where(and(eq(categories.id, id), eq(categories.tenantId, ctx.tenantId)));
    if (!c) throw notFound("Category not found");
    const patch: Partial<typeof categories.$inferInsert> = { updatedAt: new Date() };
    if (input.nameAr !== undefined) {
      if (!input.nameAr.trim()) throw invalid("nameAr", "Enter a name", "required");
      patch.nameAr = input.nameAr.trim().slice(0, 60);
    }
    if (input.nameEn !== undefined) {
      if (!input.nameEn.trim()) throw invalid("nameEn", "Enter a name", "required");
      patch.nameEn = input.nameEn.trim().slice(0, 60);
    }
    if (input.spendingClass !== undefined) {
      if (c.kind !== "expense") throw invalid("spendingClass", "Only expense categories have a spending class");
      patch.spendingClass = input.spendingClass;
    }
    // Transactions reference the category id, so a rename keeps every link.
    await tx.update(categories).set(patch).where(eq(categories.id, id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "category.updated", entityType: "category", entityId: id, before: { nameAr: c.nameAr, nameEn: c.nameEn, spendingClass: c.spendingClass }, after: input, request });
    return { id, nameAr: patch.nameAr ?? c.nameAr, nameEn: patch.nameEn ?? c.nameEn, spendingClass: patch.spendingClass !== undefined ? patch.spendingClass : c.spendingClass };
  });
}

// ------------------------------------------------------------------ F03 income sources, F05 spending classes

export async function personalSummary(ctx: WorkspaceContext, from: string, to: string) {
  assertPermission(ctx, "reports:read");
  range(from, to);
  const { base } = await workspaceMoneySettings(ctx);
  const [ls, cats] = await Promise.all([plines(ctx, from, to), categoryMap(ctx)]);
  const top = (id: string) => {
    let c = cats.get(id);
    while (c?.parentId && cats.get(c.parentId)) c = cats.get(c.parentId);
    return c;
  };
  const income = ls.filter((l) => l.cls === "income");
  const expense = ls.filter((l) => l.cls === "expense");
  const incomeTotal = income.reduce((s, l) => s + l.minor, 0n);
  const expenseTotal = expense.reduce((s, l) => s + l.minor, 0n);

  const src = new Map<string, { nameAr: string; nameEn: string; minor: bigint; txns: Set<string> }>();
  for (const l of income) {
    const t = top(l.categoryId);
    if (!t) continue;
    const r = src.get(t.id) ?? { nameAr: t.nameAr, nameEn: t.nameEn, minor: 0n, txns: new Set() };
    r.minor += l.minor;
    r.txns.add(l.transactionId);
    src.set(t.id, r);
  }
  const sources = [...src.entries()]
    .map(([categoryId, r]) => ({ categoryId, nameAr: r.nameAr, nameEn: r.nameEn, total: dec(r.minor, base), share: ratio(r.minor, incomeTotal), count: r.txns.size, minor: r.minor }))
    .sort((a, b) => (b.minor > a.minor ? 1 : b.minor < a.minor ? -1 : 0))
    .map((r) => ({ categoryId: r.categoryId, nameAr: r.nameAr, nameEn: r.nameEn, total: r.total, share: r.share, count: r.count }));

  const classOf = (id: string): "essential" | "discretionary" | "unclassified" => {
    const c = cats.get(id);
    if (c?.spendingClass) return c.spendingClass;
    const p = c?.parentId ? cats.get(c.parentId) : undefined;
    return p?.spendingClass ?? "unclassified";
  };
  const cls = { essential: 0n, discretionary: 0n, unclassified: 0n };
  for (const l of expense) cls[classOf(l.categoryId)] += l.minor;
  return {
    from, to, currency: base,
    income: dec(incomeTotal, base),
    expense: dec(expenseTotal, base),
    sources,
    spending: {
      essential: dec(cls.essential, base), discretionary: dec(cls.discretionary, base), unclassified: dec(cls.unclassified, base),
      essentialShare: ratio(cls.essential, expenseTotal), discretionaryShare: ratio(cls.discretionary, expenseTotal), unclassifiedShare: ratio(cls.unclassified, expenseTotal),
      /** Always true by construction; shown so the reader can see the check. */
      sumsToTotal: cls.essential + cls.discretionary + cls.unclassified === expenseTotal,
    },
  };
}

// ------------------------------------------------------------------ F04 family support

export async function listRecipients(ctx: WorkspaceContext, opts: { includeArchived?: boolean } = {}) {
  assertPermission(ctx, "transactions:read");
  const rows = await getDb()
    .select()
    .from(personalRecipients)
    .where(and(eq(personalRecipients.tenantId, ctx.tenantId), opts.includeArchived ? undefined : isNull(personalRecipients.archivedAt)))
    .orderBy(asc(personalRecipients.name));
  return rows.map((r) => ({ id: r.id, name: r.name, relation: r.relation, archived: !!r.archivedAt }));
}

export async function createRecipient(ctx: WorkspaceContext, input: { name: string; relation?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  assertPersonal(ctx);
  const name = input.name.trim();
  if (!name || name.length > 80) throw invalid("name", "Enter a name (up to 80 characters)", "required");
  return getDb().transaction(async (tx) => {
    const [r] = await tx.insert(personalRecipients).values({ tenantId: ctx.tenantId, name, relation: input.relation?.trim().slice(0, 40) || null }).returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "recipient.created", entityType: "personal_recipient", entityId: r.id, after: { name }, request });
    return { id: r.id, name: r.name, relation: r.relation, archived: false };
  });
}

export async function archiveRecipient(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  await getDb().transaction(async (tx) => {
    const [r] = await tx.update(personalRecipients).set({ archivedAt: new Date() }).where(and(eq(personalRecipients.id, id), eq(personalRecipients.tenantId, ctx.tenantId))).returning({ id: personalRecipients.id });
    if (!r) throw notFound("Recipient not found");
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "recipient.archived", entityType: "personal_recipient", entityId: id, request });
  });
}

/** Set (or clear with null) the recipient of an expense transaction. */
export async function assignRecipient(ctx: WorkspaceContext, transactionId: string, recipientId: string | null, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  await getDb().transaction(async (tx) => {
    const [t] = await tx.select({ kind: transactions.kind }).from(transactions).where(and(eq(transactions.id, transactionId), eq(transactions.tenantId, ctx.tenantId)));
    if (!t) throw notFound("Transaction not found");
    if (t.kind !== "expense") throw invalid("transactionId", "Only an expense can be tagged with a recipient");
    if (recipientId) {
      const [r] = await tx.select({ archivedAt: personalRecipients.archivedAt }).from(personalRecipients).where(and(eq(personalRecipients.id, recipientId), eq(personalRecipients.tenantId, ctx.tenantId)));
      if (!r || r.archivedAt) throw invalid("recipientId", "Recipient not found", "not_found");
      await tx
        .insert(transactionRecipients)
        .values({ tenantId: ctx.tenantId, transactionId, recipientId })
        .onConflictDoUpdate({ target: [transactionRecipients.tenantId, transactionRecipients.transactionId], set: { recipientId } });
    } else {
      await tx.delete(transactionRecipients).where(and(eq(transactionRecipients.tenantId, ctx.tenantId), eq(transactionRecipients.transactionId, transactionId)));
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "transaction.recipient_set", entityType: "transaction", entityId: transactionId, after: { recipientId }, request });
  });
}

export async function recipientsFor(ctx: WorkspaceContext, transactionIds: string[]) {
  if (transactionIds.length === 0) return new Map<string, string>();
  const rows = await getDb()
    .select({ t: transactionRecipients.transactionId, r: transactionRecipients.recipientId })
    .from(transactionRecipients)
    .where(and(eq(transactionRecipients.tenantId, ctx.tenantId), inArray(transactionRecipients.transactionId, transactionIds)));
  return new Map(rows.map((x) => [x.t, x.r]));
}

export async function familySupport(ctx: WorkspaceContext, from: string, to: string, recipientIds: string[] = []) {
  assertPermission(ctx, "reports:read");
  range(from, to);
  const { base } = await workspaceMoneySettings(ctx);
  const [ls, people] = await Promise.all([plines(ctx, from, to), listRecipients(ctx, { includeArchived: true })]);
  const exp = ls.filter((l) => l.cls === "expense");
  const map = await recipientsFor(ctx, [...new Set(exp.map((l) => l.transactionId))]);
  const wanted = recipientIds.length ? new Set(recipientIds) : null;
  const per = new Map<string, { minor: bigint; txns: Set<string> }>();
  for (const l of exp) {
    const r = map.get(l.transactionId);
    if (!r || (wanted && !wanted.has(r))) continue;
    const x = per.get(r) ?? { minor: 0n, txns: new Set() };
    x.minor += l.minor;
    x.txns.add(l.transactionId);
    per.set(r, x);
  }
  const rows = people
    .filter((p) => (wanted ? wanted.has(p.id) : per.has(p.id) || !p.archived))
    .map((p) => ({ recipientId: p.id, name: p.name, relation: p.relation, total: dec(per.get(p.id)?.minor ?? 0n, base), count: per.get(p.id)?.txns.size ?? 0 }));
  const total = [...per.values()].reduce((s, x) => s + x.minor, 0n);
  return { from, to, currency: base, rows, total: dec(total, base) };
}

// ------------------------------------------------------------------ F07 paid on behalf of someone

async function cashAccount(tx: DbExecutor, ctx: WorkspaceContext, accountId: string) {
  const { base } = await workspaceMoneySettings(ctx, tx);
  const acc = await accountForPosting(tx, ctx, accountId, "accountId");
  if (acc.currency !== base) throw invalid("accountId", `Choose a ${base} account`, "currency_mismatch");
  return { acc, cur: base as CurrencyCode };
}

export async function recordPaidOnBehalf(ctx: WorkspaceContext, input: { person: string; accountId: string; amount: string; date: string; description?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  assertPersonal(ctx);
  const person = input.person.trim();
  if (!person) throw invalid("person", "For whom did you pay?", "required");
  return getDb().transaction(async (tx) => {
    const { acc, cur } = await cashAccount(tx, ctx, input.accountId);
    const amount = parseAmountMinor(input.amount, cur);
    const recv = (await systemLedger(tx, ctx.tenantId, "reimbursement_receivable")).id;
    const p = await postTransaction(tx, ctx, {
      kind: "reimbursement", occurredOn: input.date, description: (input.description?.trim() || `دفعت عن ${person}`).slice(0, 200), amountMinor: amount, currency: cur,
      sourceType: "manual", sourceMeta: { paidOnBehalfOf: person }, idempotencyKey: `onbehalf:${crypto.randomUUID()}`,
      lines: [line(recv, "debit", amount, cur), line(acc.ledgerAccountId, "credit", amount, cur)],
    });
    const [r] = await tx
      .insert(personalReceivables)
      .values({ tenantId: ctx.tenantId, person: person.slice(0, 80), description: input.description?.trim().slice(0, 200) || null, amountMinor: amount, currency: cur, incurredOn: input.date, transactionId: p.transactionId, createdByUserId: ctx.userId })
      .returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "receivable.recorded", entityType: "personal_receivable", entityId: r.id, after: { person, amount: input.amount }, request });
    return r.id;
  });
}

async function repaidMinor(db: DbExecutor, ctx: WorkspaceContext, ids: string[]) {
  if (ids.length === 0) return new Map<string, bigint>();
  const rows = await db
    .select({ id: personalReceivablePayments.receivableId, s: sql<string>`coalesce(sum(${personalReceivablePayments.amountMinor}), 0)::text` })
    .from(personalReceivablePayments)
    .innerJoin(transactions, eq(transactions.id, personalReceivablePayments.transactionId))
    .where(and(eq(personalReceivablePayments.tenantId, ctx.tenantId), inArray(personalReceivablePayments.receivableId, ids), inArray(transactions.status, [...LIVE])))
    .groupBy(personalReceivablePayments.receivableId);
  return new Map(rows.map((r) => [r.id, BigInt(r.s)]));
}

export async function recordRepayment(ctx: WorkspaceContext, id: string, input: { accountId: string; amount: string; date: string }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const [r] = await tx.select().from(personalReceivables).where(and(eq(personalReceivables.id, id), eq(personalReceivables.tenantId, ctx.tenantId))).for("update");
    if (!r) throw notFound("Not found");
    const [orig] = await tx.select({ status: transactions.status }).from(transactions).where(eq(transactions.id, r.transactionId));
    if (!orig || !(LIVE as readonly string[]).includes(orig.status)) throw conflict("The original payment was voided");
    const { acc, cur } = await cashAccount(tx, ctx, input.accountId);
    if (cur !== r.currency) throw invalid("accountId", `Choose a ${r.currency} account`, "currency_mismatch");
    const amount = parseAmountMinor(input.amount, cur);
    const paid = (await repaidMinor(tx, ctx, [id])).get(id) ?? 0n;
    const left = r.amountMinor - paid;
    if (left <= 0n) throw conflict("Already repaid in full");
    if (amount > left) throw invalid("amount", `Only ${dec(left, cur)} is still owed`, "too_large");
    const recv = (await systemLedger(tx, ctx.tenantId, "reimbursement_receivable")).id;
    const p = await postTransaction(tx, ctx, {
      kind: "reimbursement", occurredOn: input.date, description: `سداد من ${r.person}`.slice(0, 200), amountMinor: amount, currency: cur,
      sourceType: "manual", sourceMeta: { receivableId: id }, idempotencyKey: `onbehalf-pay:${crypto.randomUUID()}`,
      lines: [line(acc.ledgerAccountId, "debit", amount, cur), line(recv, "credit", amount, cur)],
    });
    await tx.insert(personalReceivablePayments).values({ tenantId: ctx.tenantId, receivableId: id, amountMinor: amount, paidOn: input.date, transactionId: p.transactionId });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "receivable.repaid", entityType: "personal_receivable", entityId: id, after: { amount: input.amount }, request });
  });
  return (await listReceivables(ctx)).items.find((x) => x.id === id)!;
}

export async function listReceivables(ctx: WorkspaceContext) {
  assertPermission(ctx, "transactions:read");
  const { base } = await workspaceMoneySettings(ctx);
  const rows = await getDb()
    .select({ r: personalReceivables, status: transactions.status })
    .from(personalReceivables)
    .innerJoin(transactions, eq(transactions.id, personalReceivables.transactionId))
    .where(eq(personalReceivables.tenantId, ctx.tenantId))
    .orderBy(asc(personalReceivables.incurredOn), asc(personalReceivables.createdAt));
  const live = rows.filter((x) => (LIVE as readonly string[]).includes(x.status));
  const paid = await repaidMinor(getDb(), ctx, live.map((x) => x.r.id));
  let outstanding = 0n;
  const items = live.map(({ r }) => {
    const p = paid.get(r.id) ?? 0n;
    const left = r.amountMinor - p;
    if (r.currency === base) outstanding += left;
    return { id: r.id, person: r.person, description: r.description, currency: r.currency, amount: dec(r.amountMinor, r.currency), repaid: dec(p, r.currency), outstanding: dec(left, r.currency), incurredOn: r.incurredOn, open: left > 0n };
  });
  return { currency: base, outstanding: dec(outstanding, base), items };
}

// ------------------------------------------------------------------ F08 giving

async function charityIds(ctx: WorkspaceContext, db: DbExecutor = getDb()) {
  const cats = await categoryMap(ctx, db);
  const root = [...cats.values()].find((c) => c.systemKey === "charity");
  if (!root) return new Set<string>();
  const ids = new Set([root.id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of cats.values()) {
      if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) {
        ids.add(c.id);
        grew = true;
      }
    }
  }
  return ids;
}

export async function giving(ctx: WorkspaceContext, year?: number) {
  assertPermission(ctx, "reports:read");
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const y = year ?? Number(todayIn(timezone).slice(0, 4));
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw invalid("year", "Choose a year between 2000 and 2100");
  const [ls, ids, [t]] = await Promise.all([
    plines(ctx, `${y}-01-01`, `${y}-12-31`),
    charityIds(ctx),
    getDb().select().from(givingTargets).where(and(eq(givingTargets.tenantId, ctx.tenantId), eq(givingTargets.year, y))),
  ]);
  const given = ls.filter((l) => l.cls === "expense" && ids.has(l.categoryId)).reduce((s, l) => s + l.minor, 0n);
  const target = t?.targetMinor ?? null;
  return {
    year: y, currency: base, given: dec(given, base),
    target: target === null ? null : dec(target, base),
    progress: target === null ? null : ratio(given, target),
    remaining: target === null ? null : dec(given >= target ? 0n : target - given, base),
  };
}

export async function setGivingTarget(ctx: WorkspaceContext, input: { year: number; amount: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "budgets:write");
  assertPersonal(ctx);
  const { base } = await workspaceMoneySettings(ctx);
  if (!Number.isInteger(input.year) || input.year < 2000 || input.year > 2100) throw invalid("year", "Choose a year between 2000 and 2100");
  await getDb().transaction(async (tx) => {
    if (input.amount === null) {
      await tx.delete(givingTargets).where(and(eq(givingTargets.tenantId, ctx.tenantId), eq(givingTargets.year, input.year)));
    } else {
      const amt = parseAmountMinor(input.amount, base);
      await tx
        .insert(givingTargets)
        .values({ tenantId: ctx.tenantId, year: input.year, targetMinor: amt })
        .onConflictDoUpdate({ target: [givingTargets.tenantId, givingTargets.year], set: { targetMinor: amt, updatedAt: new Date() } });
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "giving_target.set", entityType: "giving_target", entityId: ctx.tenantId, after: input, request });
  });
  return giving(ctx, input.year);
}

// ------------------------------------------------------------------ F10 health snapshot

const CASH_KINDS = new Set(["bank_current", "bank_savings", "cash_wallet", "digital_wallet"]);

function monthStart(d: string, back: number) {
  let y = Number(d.slice(0, 4));
  let m = Number(d.slice(5, 7)) - back;
  while (m < 1) {
    m += 12;
    y--;
  }
  return `${y}-${String(m).padStart(2, "0")}-01`;
}

export async function healthSnapshot(ctx: WorkspaceContext, asOf?: string) {
  assertPermission(ctx, "reports:read");
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = asOf ?? todayIn(timezone);
  if (!DATE.test(today)) throw invalid("asOf", "Use YYYY-MM-DD");
  const recentFrom = monthStart(today, 3);
  const recentTo = addDays(monthStart(today, 0), -1);
  const priorFrom = monthStart(today, 6);
  const ls = await plines(ctx, priorFrom, recentTo);
  const sum = (cls: string, from: string, to: string) => ls.filter((l) => l.cls === cls && l.date >= from && l.date <= to).reduce((s, l) => s + l.minor, 0n);
  const recentExp = sum("expense", recentFrom, recentTo);
  const priorExp = sum("expense", priorFrom, addDays(recentFrom, -1));
  const recentInc = sum("income", recentFrom, recentTo);
  const months = BigInt(monthsInRange(recentFrom, recentTo).length);
  const baseline = recentExp > 0n ? roundDiv(recentExp, months) : null;
  const avgIncome = recentInc > 0n ? roundDiv(recentInc, months) : null;

  const accounts = (await listAccounts(ctx)).filter((a) => CASH_KINDS.has(a.kind) && a.currency === base);
  const cash = accounts.reduce((s, a) => s + (a.balanceMinor ?? 0n), 0n);

  const to = addDays(today, 30);
  let dues = 0n;
  for (const d of await dueInstallmentsBetween(ctx, today, to, { all: true })) if (d.direction === "borrowed" && d.currency === base) dues += parseAmountMinor(d.payment, base);
  for (const d of await bnplDueBetween(ctx, today, to)) if (d.currency === base) dues += parseAmountMinor(d.total, base);

  const months2 = (n: bigint, dd: bigint) => (Number(roundDiv(n * 10n, dd)) / 10).toFixed(1);
  return {
    asOf: today, currency: base,
    window: { from: recentFrom, to: recentTo, previousFrom: priorFrom },
    baselineMonthlyExpense: baseline === null ? null : dec(baseline, base),
    averageMonthlyIncome: avgIncome === null ? null : dec(avgIncome, base),
    cash: dec(cash, base),
    /** Months of expenses covered by cash; null = N/A (no expense baseline). */
    emergencyMonths: baseline === null ? null : months2(cash, baseline),
    debtDue30: dec(dues, base),
    /** % of monthly income; null = N/A (no income). */
    debtBurden: avgIncome === null ? null : ratio(dues, avgIncome),
    /** % change of the last 3 months' spending vs the 3 before; null = N/A. */
    spendingTrend: pctChange(priorExp, recentExp),
    recentExpense: dec(recentExp, base),
    previousExpense: dec(priorExp, base),
  };
}
