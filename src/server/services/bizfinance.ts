import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { bizDimensions, bizReimbursements, businessSettings, categories, fixedAssetDepreciation, fixedAssets, ledgerAccounts, tenants, transactionDimensions, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { accountForPosting, parseAmountMinor, postTransaction, systemLedger, workspaceMoneySettings } from "./ledger";
import { ensureCategory, line } from "./loans";
import { balanceSheetComparison, daysInRange } from "./reports";

/**
 * Business finance (M03). Business workspaces only.
 *
 *  Owner contribution  DR bank / CR 3200 owner capital (or 2300 loan from owner). Never revenue.
 *  Owner withdrawal    DR 3300 drawings (or 3400 dividends, per settings) / CR bank. Never an expense.
 *  Reimbursable cost   DR expense (category) / CR 2400 reimbursements payable; settling: DR 2400 / CR bank.
 *  Fixed asset         DR 1500 fixed assets / CR bank (capital expenditure, not an expense);
 *                      monthly: DR depreciation expense / CR 1590 accumulated depreciation.
 *  Period lock         see ledger.assertPeriodOpen (every journal entry).
 *
 * P&L: revenue (income lines), cost of sales (expense categories marked 'direct'),
 * gross profit, overhead (all other expense lines incl. depreciation, fees, FX), operating = net profit.
 * Accrual basis = the ledger. Cash basis = income/expense lines of entries that move a money account,
 * plus invoice receipts / bill payments spread over the document's categories (VAT share left out),
 * plus reimbursements when paid back. Depreciation, unpaid invoices and unpaid bills are not cash.
 */

const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const LIVE = ["posted", "reconciled"] as const;

const SYS = {
  owner_dividends: { code: "3400", nameAr: "توزيعات أرباح", nameEn: "Dividends", accountClass: "equity", parent: "3000" },
  fixed_assets: { code: "1500", nameAr: "أصول ثابتة (بالتكلفة)", nameEn: "Fixed assets (cost)", accountClass: "asset", parent: "1000" },
  accumulated_depreciation: { code: "1590", nameAr: "مجمع الإهلاك", nameEn: "Accumulated depreciation", accountClass: "asset", parent: "1000" },
} as const;

async function sysAccount(tx: DbExecutor, ctx: WorkspaceContext, key: keyof typeof SYS | string) {
  const [row] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, ctx.tenantId), eq(ledgerAccounts.systemKey, key)));
  if (row) return row.id;
  const d = SYS[key as keyof typeof SYS];
  if (!d) throw new Error(`system ledger account ${key} missing`);
  const { base } = await workspaceMoneySettings(ctx, tx);
  const [parent] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, ctx.tenantId), eq(ledgerAccounts.code, d.parent)));
  const [la] = await tx
    .insert(ledgerAccounts)
    .values({ tenantId: ctx.tenantId, code: d.code, nameAr: d.nameAr, nameEn: d.nameEn, accountClass: d.accountClass, parentId: parent?.id ?? null, currency: base, systemKey: key })
    .onConflictDoNothing()
    .returning({ id: ledgerAccounts.id });
  if (la) return la.id;
  const [again] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, ctx.tenantId), eq(ledgerAccounts.systemKey, key)));
  if (!again) throw conflict(`Ledger code ${d.code} is already used; cannot create ${d.nameEn}`);
  return again.id;
}

async function assertBusiness(db: DbExecutor, ctx: WorkspaceContext) {
  const [t] = await db.select({ kind: tenants.kind }).from(tenants).where(eq(tenants.id, ctx.tenantId));
  if (t?.kind !== "business") throw conflict("Available in business workspaces only");
}

async function baseCash(tx: DbExecutor, ctx: WorkspaceContext, accountId: string) {
  const { base } = await workspaceMoneySettings(ctx, tx);
  const acc = await accountForPosting(tx, ctx, accountId, "accountId");
  if (acc.currency !== base) throw invalid("accountId", `Choose a ${base} account`, "currency_mismatch");
  return { acc, cur: base as CurrencyCode };
}

// ------------------------------------------------------------------ settings (F12, F16)

export async function getFinanceSettings(ctx: WorkspaceContext) {
  const [s] = await getDb().select().from(businessSettings).where(eq(businessSettings.tenantId, ctx.tenantId));
  return { lockedThrough: s?.lockedThrough ?? null, ownerDrawAs: (s?.ownerDrawAs ?? "drawings") as "drawings" | "dividends" };
}

export async function setFinanceSettings(ctx: WorkspaceContext, input: { lockedThrough?: string | null; ownerDrawAs?: "drawings" | "dividends" }, request?: RequestMeta) {
  if (input.lockedThrough !== undefined) assertPermission(ctx, "periods:manage");
  if (input.ownerDrawAs !== undefined) assertPermission(ctx, "workspace:update");
  await assertBusiness(getDb(), ctx);
  const before = await getFinanceSettings(ctx);
  const set = { ...(input.lockedThrough !== undefined ? { lockedThrough: input.lockedThrough } : {}), ...(input.ownerDrawAs ? { ownerDrawAs: input.ownerDrawAs } : {}), updatedAt: new Date() };
  await getDb().transaction(async (tx) => {
    await tx.insert(businessSettings).values({ tenantId: ctx.tenantId, ...set }).onConflictDoUpdate({ target: businessSettings.tenantId, set });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "business.finance_settings_updated", entityType: "business_settings", entityId: ctx.tenantId, before, after: { ...before, ...input }, request });
  });
  return getFinanceSettings(ctx);
}

// ------------------------------------------------------------------ owner flows (F11, F12)

export async function ownerContribution(ctx: WorkspaceContext, input: { accountId: string; amount: string; date: string; as: "equity" | "loan"; description?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  return getDb().transaction(async (tx) => {
    await assertBusiness(tx, ctx);
    const { acc, cur } = await baseCash(tx, ctx, input.accountId);
    const amount = parseAmountMinor(input.amount, cur);
    const target = (await systemLedger(tx, ctx.tenantId, input.as === "loan" ? "owner_loan" : "owner_capital")).id;
    const p = await postTransaction(tx, ctx, {
      kind: "owner_contribution", occurredOn: input.date, description: (input.description?.trim() || (input.as === "loan" ? "قرض من المالك" : "مساهمة رأس مال من المالك")).slice(0, 200),
      amountMinor: amount, currency: cur, sourceType: "manual", sourceMeta: { owner: input.as }, idempotencyKey: `owner-in:${crypto.randomUUID()}`,
      lines: [line(acc.ledgerAccountId, "debit", amount, cur), line(target, "credit", amount, cur)],
    });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "owner.contribution", entityType: "transaction", entityId: p.transactionId, after: { amount: input.amount, as: input.as }, request });
    return { transactionId: p.transactionId };
  });
}

export async function ownerWithdrawal(ctx: WorkspaceContext, input: { accountId: string; amount: string; date: string; description?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  const { ownerDrawAs } = await getFinanceSettings(ctx);
  return getDb().transaction(async (tx) => {
    await assertBusiness(tx, ctx);
    const { acc, cur } = await baseCash(tx, ctx, input.accountId);
    const amount = parseAmountMinor(input.amount, cur);
    const target = ownerDrawAs === "dividends" ? await sysAccount(tx, ctx, "owner_dividends") : (await systemLedger(tx, ctx.tenantId, "owner_drawings")).id;
    const p = await postTransaction(tx, ctx, {
      kind: "owner_withdrawal", occurredOn: input.date, description: (input.description?.trim() || (ownerDrawAs === "dividends" ? "توزيعات أرباح" : "مسحوبات المالك")).slice(0, 200),
      amountMinor: amount, currency: cur, sourceType: "manual", sourceMeta: { owner: ownerDrawAs }, idempotencyKey: `owner-out:${crypto.randomUUID()}`,
      lines: [line(target, "debit", amount, cur), line(acc.ledgerAccountId, "credit", amount, cur)],
    });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "owner.withdrawal", entityType: "transaction", entityId: p.transactionId, after: { amount: input.amount, as: ownerDrawAs }, request });
    return { transactionId: p.transactionId, as: ownerDrawAs };
  });
}

// ------------------------------------------------------------------ reimbursements (F13)

async function expenseCategory(tx: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [c] = await tx.select({ kind: categories.kind, archivedAt: categories.archivedAt }).from(categories).where(and(eq(categories.id, id), eq(categories.tenantId, ctx.tenantId)));
  if (!c || c.archivedAt || c.kind !== "expense") throw invalid("categoryId", "Choose an expense category", "invalid_category");
}

export async function recordReimbursable(ctx: WorkspaceContext, input: { payee: string; categoryId: string; amount: string; date: string; description?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  return getDb().transaction(async (tx) => {
    await assertBusiness(tx, ctx);
    await expenseCategory(tx, ctx, input.categoryId);
    const { base } = await workspaceMoneySettings(ctx, tx);
    const cur = base as CurrencyCode;
    const amount = parseAmountMinor(input.amount, cur);
    const payee = input.payee.trim();
    if (!payee) throw invalid("payee", "Who paid?", "required");
    const p = await postTransaction(tx, ctx, {
      kind: "expense", occurredOn: input.date, description: (input.description?.trim() || `مصروف دفعه ${payee}`).slice(0, 200),
      amountMinor: amount, currency: cur, sourceType: "manual", sourceMeta: { reimbursable: payee }, idempotencyKey: `reimb:${crypto.randomUUID()}`,
      lines: [line((await systemLedger(tx, ctx.tenantId, "expense")).id, "debit", amount, cur, input.categoryId), line((await systemLedger(tx, ctx.tenantId, "reimbursement_payable")).id, "credit", amount, cur)],
    });
    const [r] = await tx.insert(bizReimbursements).values({ tenantId: ctx.tenantId, payee, categoryId: input.categoryId, amountMinor: amount, incurredOn: input.date, expenseTransactionId: p.transactionId, createdByUserId: ctx.userId }).returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "reimbursement.recorded", entityType: "biz_reimbursement", entityId: r.id, after: { payee, amount: input.amount }, request });
    return r.id;
  });
}

export async function settleReimbursement(ctx: WorkspaceContext, id: string, input: { accountId: string; date: string }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const [r] = await tx.select().from(bizReimbursements).where(and(eq(bizReimbursements.id, id), eq(bizReimbursements.tenantId, ctx.tenantId))).for("update");
    if (!r) throw notFound("Reimbursement not found");
    if (r.settledOn) throw conflict("Already reimbursed");
    const [exp] = await tx.select({ status: transactions.status }).from(transactions).where(eq(transactions.id, r.expenseTransactionId));
    if (!exp || !(LIVE as readonly string[]).includes(exp.status)) throw conflict("The expense was voided");
    const { acc, cur } = await baseCash(tx, ctx, input.accountId);
    const p = await postTransaction(tx, ctx, {
      kind: "reimbursement", occurredOn: input.date, description: `سداد مصروف إلى ${r.payee}`.slice(0, 200), amountMinor: r.amountMinor, currency: cur, sourceType: "manual",
      sourceMeta: { reimbursementId: r.id }, idempotencyKey: `reimb-pay:${r.id}`,
      lines: [line((await systemLedger(tx, ctx.tenantId, "reimbursement_payable")).id, "debit", r.amountMinor, cur), line(acc.ledgerAccountId, "credit", r.amountMinor, cur)],
    });
    await tx.update(bizReimbursements).set({ settledOn: input.date, settlementTransactionId: p.transactionId }).where(eq(bizReimbursements.id, r.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "reimbursement.settled", entityType: "biz_reimbursement", entityId: r.id, request });
  });
  return (await listReimbursements(ctx)).find((r) => r.id === id)!;
}

export async function listReimbursements(ctx: WorkspaceContext) {
  assertPermission(ctx, "transactions:read");
  const { base } = await workspaceMoneySettings(ctx);
  const rows = await getDb()
    .select({ r: bizReimbursements, nameAr: categories.nameAr, nameEn: categories.nameEn, status: transactions.status })
    .from(bizReimbursements)
    .innerJoin(categories, eq(categories.id, bizReimbursements.categoryId))
    .innerJoin(transactions, eq(transactions.id, bizReimbursements.expenseTransactionId))
    .where(eq(bizReimbursements.tenantId, ctx.tenantId))
    .orderBy(asc(bizReimbursements.incurredOn));
  return rows
    .filter((x) => (LIVE as readonly string[]).includes(x.status))
    .map(({ r, nameAr, nameEn }) => ({ id: r.id, payee: r.payee, categoryNameAr: nameAr, categoryNameEn: nameEn, amount: dec(r.amountMinor, base), incurredOn: r.incurredOn, settledOn: r.settledOn, open: !r.settledOn }));
}

// ------------------------------------------------------------------ cost class (F07)

export async function setCostClass(ctx: WorkspaceContext, categoryId: string, costClass: "direct" | "overhead" | null, request?: RequestMeta) {
  assertPermission(ctx, "categories:write");
  await getDb().transaction(async (tx) => {
    await expenseCategory(tx, ctx, categoryId);
    await tx.update(categories).set({ costClass, updatedAt: new Date() }).where(and(eq(categories.id, categoryId), eq(categories.tenantId, ctx.tenantId)));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "category.cost_class_set", entityType: "category", entityId: categoryId, after: { costClass }, request });
  });
  return { categoryId, costClass };
}

export async function costClasses(ctx: WorkspaceContext) {
  assertPermission(ctx, "categories:read");
  return getDb()
    .select({ id: categories.id, nameAr: categories.nameAr, nameEn: categories.nameEn, costClass: categories.costClass })
    .from(categories)
    .where(and(eq(categories.tenantId, ctx.tenantId), eq(categories.kind, "expense"), isNull(categories.archivedAt)))
    .orderBy(asc(categories.sortOrder), asc(categories.nameEn));
}

// ------------------------------------------------------------------ projects and cost centres (F08, F09)

export type DimensionKind = "project" | "cost_center";

export async function createDimension(ctx: WorkspaceContext, input: { kind: DimensionKind; name: string }, request?: RequestMeta) {
  assertPermission(ctx, "categories:write");
  await assertBusiness(getDb(), ctx);
  const name = input.name.trim();
  if (!name) throw invalid("name", "Enter a name", "required");
  try {
    return await getDb().transaction(async (tx) => {
      const [d] = await tx.insert(bizDimensions).values({ tenantId: ctx.tenantId, kind: input.kind, name }).returning();
      await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "dimension.created", entityType: "biz_dimension", entityId: d.id, after: input, request });
      return { id: d.id, kind: d.kind as DimensionKind, name: d.name };
    });
  } catch (e) {
    const c = (e as { cause?: { code?: string } }).cause ?? (e as { code?: string });
    if (c?.code === "23505") throw conflict("That name is already used");
    throw e;
  }
}

export async function listDimensions(ctx: WorkspaceContext) {
  assertPermission(ctx, "categories:read");
  const rows = await getDb().select().from(bizDimensions).where(and(eq(bizDimensions.tenantId, ctx.tenantId), isNull(bizDimensions.archivedAt))).orderBy(asc(bizDimensions.kind), asc(bizDimensions.name));
  return rows.map((d) => ({ id: d.id, kind: d.kind as DimensionKind, name: d.name }));
}

/** Sets (or clears with null) the project and/or cost centre of one transaction. */
export async function assignDimensions(ctx: WorkspaceContext, transactionId: string, input: { projectId?: string | null; costCenterId?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const [t] = await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.id, transactionId), eq(transactions.tenantId, ctx.tenantId)));
    if (!t) throw notFound("Transaction not found");
    for (const [kind, id] of [["project", input.projectId], ["cost_center", input.costCenterId]] as const) {
      if (id === undefined) continue;
      await tx.delete(transactionDimensions).where(and(eq(transactionDimensions.transactionId, transactionId), eq(transactionDimensions.kind, kind)));
      if (id === null) continue;
      const [d] = await tx.select().from(bizDimensions).where(and(eq(bizDimensions.id, id), eq(bizDimensions.tenantId, ctx.tenantId), isNull(bizDimensions.archivedAt)));
      if (!d || d.kind !== kind) throw invalid(kind === "project" ? "projectId" : "costCenterId", `Choose a ${kind.replace("_", " ")}`, "not_found");
      await tx.insert(transactionDimensions).values({ tenantId: ctx.tenantId, transactionId, kind, dimensionId: id });
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "transaction.dimensions_set", entityType: "transaction", entityId: transactionId, after: input, request });
  });
  const rows = await getDb().select().from(transactionDimensions).where(eq(transactionDimensions.transactionId, transactionId));
  return { projectId: rows.find((r) => r.kind === "project")?.dimensionId ?? null, costCenterId: rows.find((r) => r.kind === "cost_center")?.dimensionId ?? null };
}

// ------------------------------------------------------------------ fixed assets (F15)

export function depreciationSchedule(costMinor: bigint, salvageMinor: bigint, lifeMonths: number) {
  const base = costMinor - salvageMinor;
  const monthly = base / BigInt(lifeMonths);
  return Array.from({ length: lifeMonths }, (_, i) => (i === lifeMonths - 1 ? base - monthly * BigInt(lifeMonths - 1) : monthly));
}
const monthAdd = (m: string, n: number) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const monthEnd = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
};

export async function registerFixedAsset(ctx: WorkspaceContext, input: { name: string; cost: string; salvage?: string | null; lifeMonths: number; acquiredOn: string; paidFromAccountId: string }, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  assertPermission(ctx, "transactions:post");
  return getDb().transaction(async (tx) => {
    await assertBusiness(tx, ctx);
    const { acc, cur } = await baseCash(tx, ctx, input.paidFromAccountId);
    const cost = parseAmountMinor(input.cost, cur, "cost");
    const salvage = input.salvage && input.salvage !== "0" ? parseAmountMinor(input.salvage, cur, "salvage") : 0n;
    if (salvage >= cost) throw invalid("salvage", "Salvage value must be below cost", "too_big");
    if (!Number.isInteger(input.lifeMonths) || input.lifeMonths < 1 || input.lifeMonths > 600) throw invalid("lifeMonths", "1 to 600 months", "invalid");
    const name = input.name.trim();
    if (!name) throw invalid("name", "Enter a name", "required");
    const p = await postTransaction(tx, ctx, {
      kind: "adjustment", occurredOn: input.acquiredOn, description: `شراء أصل ثابت: ${name}`.slice(0, 200), amountMinor: cost, currency: cur, sourceType: "manual",
      sourceMeta: { fixedAsset: name }, idempotencyKey: `fa-buy:${crypto.randomUUID()}`,
      lines: [line(await sysAccount(tx, ctx, "fixed_assets"), "debit", cost, cur), line(acc.ledgerAccountId, "credit", cost, cur)],
    });
    const [a] = await tx.insert(fixedAssets).values({ tenantId: ctx.tenantId, name, costMinor: cost, salvageMinor: salvage, lifeMonths: input.lifeMonths, acquiredOn: input.acquiredOn, purchaseTransactionId: p.transactionId, createdByUserId: ctx.userId }).returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "fixed_asset.registered", entityType: "fixed_asset", entityId: a.id, after: { name, cost: input.cost, lifeMonths: input.lifeMonths }, request });
    return a.id;
  });
}

/** Posts every month not yet depreciated up to and including `throughMonth` (YYYY-MM). Safe to run again. */
export async function runDepreciation(ctx: WorkspaceContext, throughMonth: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(throughMonth)) throw invalid("month", "Use YYYY-MM");
  let posted = 0;
  await getDb().transaction(async (tx) => {
    await assertBusiness(tx, ctx);
    const { base } = await workspaceMoneySettings(ctx, tx);
    const cur = base as CurrencyCode;
    const assets = await tx.select().from(fixedAssets).where(eq(fixedAssets.tenantId, ctx.tenantId)).for("update");
    if (!assets.length) return;
    const done = await tx.select().from(fixedAssetDepreciation).where(inArray(fixedAssetDepreciation.assetId, assets.map((a) => a.id)));
    const expense = (await systemLedger(tx, ctx.tenantId, "expense")).id;
    const accum = await sysAccount(tx, ctx, "accumulated_depreciation");
    const catId = await ensureCategory(tx, ctx.tenantId, "depreciation", "expense", "الإهلاك", "Depreciation");
    for (const a of assets) {
      const [purchase] = a.purchaseTransactionId ? await tx.select({ status: transactions.status }).from(transactions).where(eq(transactions.id, a.purchaseTransactionId)) : [];
      if (purchase && !(LIVE as readonly string[]).includes(purchase.status)) continue;
      const sched = depreciationSchedule(a.costMinor, a.salvageMinor, a.lifeMonths);
      const first = a.acquiredOn.slice(0, 7);
      for (let i = 0; i < sched.length; i++) {
        const m = monthAdd(first, i);
        if (m > throughMonth) break;
        if (done.some((d) => d.assetId === a.id && d.period.slice(0, 7) === m) || sched[i] <= 0n) continue;
        const p = await postTransaction(tx, ctx, {
          kind: "adjustment", occurredOn: monthEnd(m), description: `إهلاك ${a.name} (${m})`.slice(0, 200), amountMinor: sched[i], currency: cur, sourceType: "manual",
          sourceMeta: { depreciation: a.id, period: m }, idempotencyKey: `fa-dep:${a.id}:${m}`,
          lines: [line(expense, "debit", sched[i], cur, catId), line(accum, "credit", sched[i], cur)],
        });
        await tx.insert(fixedAssetDepreciation).values({ assetId: a.id, tenantId: ctx.tenantId, period: `${m}-01`, amountMinor: sched[i], transactionId: p.transactionId });
        posted++;
      }
    }
    if (posted) await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "fixed_asset.depreciation_run", entityType: "fixed_asset", entityId: ctx.tenantId, after: { throughMonth, posted }, request });
  });
  return { posted };
}

export async function listFixedAssets(ctx: WorkspaceContext) {
  assertPermission(ctx, "reports:read");
  const { base } = await workspaceMoneySettings(ctx);
  const assets = await getDb().select().from(fixedAssets).where(eq(fixedAssets.tenantId, ctx.tenantId)).orderBy(asc(fixedAssets.acquiredOn));
  if (!assets.length) return [];
  const dep = (await getDb().execute(sql`
    select d.asset_id, coalesce(sum(d.amount_minor), 0)::text as total, count(*)::int as months
    from fixed_asset_depreciation d join transactions t on t.id = d.transaction_id
    where d.tenant_id = ${ctx.tenantId} and t.status in ('posted', 'reconciled') group by d.asset_id`)) as unknown as { asset_id: string; total: string; months: number }[];
  return assets.map((a) => {
    const d = dep.find((x) => x.asset_id === a.id);
    const acc = BigInt(d?.total ?? "0");
    const sched = depreciationSchedule(a.costMinor, a.salvageMinor, a.lifeMonths);
    return {
      id: a.id, name: a.name, acquiredOn: a.acquiredOn, lifeMonths: a.lifeMonths, method: a.method,
      cost: dec(a.costMinor, base), salvage: dec(a.salvageMinor, base), monthly: dec(sched[0], base),
      accumulated: dec(acc, base), netBookValue: dec(a.costMinor - acc, base), monthsDone: d?.months ?? 0,
    };
  });
}

// ------------------------------------------------------------------ P&L (F07, F08, F09, F10, F18)

interface PnlLine {
  cls: "income" | "expense";
  categoryId: string | null;
  nameAr: string;
  nameEn: string;
  direct: boolean;
  minor: bigint;
  project: string | null;
  costCenter: string | null;
}

async function accrualLines(ctx: WorkspaceContext, from: string, to: string): Promise<PnlLine[]> {
  const rows = (await getDb().execute(sql`
    select la.account_class as cls, l.category_id, coalesce(c.name_ar, la.name_ar) as name_ar, coalesce(c.name_en, la.name_en) as name_en,
      coalesce(c.cost_class = 'direct', false) as direct, pd.dimension_id as project, cd.dimension_id as cost_center,
      sum(case when l.direction = (case when la.account_class = 'expense' then 'debit' else 'credit' end)::entry_direction then l.functional_amount_minor else -l.functional_amount_minor end)::text as total
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    join ledger_accounts la on la.id = l.ledger_account_id and la.tenant_id = l.tenant_id
    left join categories c on c.id = l.category_id and c.tenant_id = l.tenant_id
    left join transaction_dimensions pd on pd.transaction_id = t.id and pd.kind = 'project'
    left join transaction_dimensions cd on cd.transaction_id = t.id and cd.kind = 'cost_center'
    where l.tenant_id = ${ctx.tenantId} and e.status = 'posted' and e.reversal_of_entry_id is null and e.finalized_at is not null
      and t.status in ('posted', 'reconciled') and t.kind <> 'transfer' and la.account_class in ('income', 'expense')
      and e.entry_date >= ${from} and e.entry_date <= ${to}
    group by 1, 2, 3, 4, 5, 6, 7`)) as unknown as { cls: "income" | "expense"; category_id: string | null; name_ar: string; name_en: string; direct: boolean; project: string | null; cost_center: string | null; total: string }[];
  return rows.map((r) => ({ cls: r.cls, categoryId: r.category_id, nameAr: r.name_ar, nameEn: r.name_en, direct: r.direct, minor: BigInt(r.total), project: r.project, costCenter: r.cost_center }));
}

async function cashLines(ctx: WorkspaceContext, from: string, to: string): Promise<PnlLine[]> {
  const db = getDb();
  // 1. Income/expense lines of entries that also move a money account (bank, cash, wallet, card).
  const direct = (await db.execute(sql`
    select la.account_class as cls, l.category_id, coalesce(c.name_ar, la.name_ar) as name_ar, coalesce(c.name_en, la.name_en) as name_en,
      coalesce(c.cost_class = 'direct', false) as direct, pd.dimension_id as project, cd.dimension_id as cost_center,
      sum(case when l.direction = (case when la.account_class = 'expense' then 'debit' else 'credit' end)::entry_direction then l.functional_amount_minor else -l.functional_amount_minor end)::text as total
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    join ledger_accounts la on la.id = l.ledger_account_id and la.tenant_id = l.tenant_id
    left join categories c on c.id = l.category_id and c.tenant_id = l.tenant_id
    left join transaction_dimensions pd on pd.transaction_id = t.id and pd.kind = 'project'
    left join transaction_dimensions cd on cd.transaction_id = t.id and cd.kind = 'cost_center'
    where l.tenant_id = ${ctx.tenantId} and e.status = 'posted' and e.reversal_of_entry_id is null and e.finalized_at is not null
      and t.status in ('posted', 'reconciled') and t.kind <> 'transfer' and la.account_class in ('income', 'expense')
      and e.entry_date >= ${from} and e.entry_date <= ${to}
      and exists (select 1 from journal_entry_lines m join financial_accounts f on f.ledger_account_id = m.ledger_account_id and f.tenant_id = m.tenant_id
                  where m.journal_entry_id = e.id and m.tenant_id = e.tenant_id)
    group by 1, 2, 3, 4, 5, 6, 7`)) as unknown as { cls: "income" | "expense"; category_id: string | null; name_ar: string; name_en: string; direct: boolean; project: string | null; cost_center: string | null; total: string }[];
  const out: PnlLine[] = direct.map((r) => ({ cls: r.cls, categoryId: r.category_id, nameAr: r.name_ar, nameEn: r.name_en, direct: r.direct, minor: BigInt(r.total), project: r.project, costCenter: r.cost_center }));
  // 2. Receipts and bill payments, spread over the document's lines (net share only).
  const pays = (await db.execute(sql`
    select ev.amount_minor::text as amount, d.kind, d.total_minor::text as total, d.posting_transaction_id as doc_txn,
      bl.category_id, bl.net_minor::text as net, bl.line_no, c.name_ar, c.name_en, coalesce(c.cost_class = 'direct', false) as direct
    from biz_doc_events ev
    join transactions pt on pt.id = ev.transaction_id and pt.status in ('posted', 'reconciled')
    join biz_docs d on d.id = ev.doc_id and d.tenant_id = ev.tenant_id
    join biz_doc_lines bl on bl.doc_id = d.id and bl.tenant_id = d.tenant_id
    join categories c on c.id = bl.category_id and c.tenant_id = bl.tenant_id
    where ev.tenant_id = ${ctx.tenantId} and ev.kind = 'payment' and ev.occurred_on >= ${from} and ev.occurred_on <= ${to}
    order by ev.id, bl.line_no`)) as unknown as { amount: string; kind: "invoice" | "bill"; total: string; doc_txn: string | null; category_id: string; net: string; line_no: number; name_ar: string; name_en: string; direct: boolean }[];
  const dims = await db.select().from(transactionDimensions).where(eq(transactionDimensions.tenantId, ctx.tenantId));
  const dimOf = (txn: string | null, kind: string) => (txn ? (dims.find((d) => d.transactionId === txn && d.kind === kind)?.dimensionId ?? null) : null);
  for (const p of pays) {
    const share = (BigInt(p.amount) * BigInt(p.net)) / BigInt(p.total);
    out.push({ cls: p.kind === "invoice" ? "income" : "expense", categoryId: p.category_id, nameAr: p.name_ar, nameEn: p.name_en, direct: p.direct, minor: share, project: dimOf(p.doc_txn, "project"), costCenter: dimOf(p.doc_txn, "cost_center") });
  }
  // 3. Reimbursements count when paid back.
  const reimb = (await db.execute(sql`
    select r.amount_minor::text as amount, r.category_id, r.expense_transaction_id as txn, c.name_ar, c.name_en, coalesce(c.cost_class = 'direct', false) as direct
    from biz_reimbursements r
    join transactions st on st.id = r.settlement_transaction_id and st.status in ('posted', 'reconciled')
    join categories c on c.id = r.category_id
    where r.tenant_id = ${ctx.tenantId} and r.settled_on >= ${from} and r.settled_on <= ${to}`)) as unknown as { amount: string; category_id: string; txn: string; name_ar: string; name_en: string; direct: boolean }[];
  for (const r of reimb) out.push({ cls: "expense", categoryId: r.category_id, nameAr: r.name_ar, nameEn: r.name_en, direct: r.direct, minor: BigInt(r.amount), project: dimOf(r.txn, "project"), costCenter: dimOf(r.txn, "cost_center") });
  return out;
}

function summarize(ls: PnlLine[], base: string) {
  const group = (xs: PnlLine[]) => {
    const m = new Map<string, { categoryId: string | null; nameAr: string; nameEn: string; minor: bigint }>();
    for (const l of xs) {
      const k = l.categoryId ?? `acct:${l.nameEn}`;
      const r = m.get(k) ?? { categoryId: l.categoryId, nameAr: l.nameAr, nameEn: l.nameEn, minor: 0n };
      r.minor += l.minor;
      m.set(k, r);
    }
    return [...m.values()].filter((r) => r.minor !== 0n).sort((a, b) => (b.minor > a.minor ? 1 : b.minor < a.minor ? -1 : 0)).map((r) => ({ ...r, total: dec(r.minor, base) }));
  };
  const rev = ls.filter((l) => l.cls === "income");
  const cos = ls.filter((l) => l.cls === "expense" && l.direct);
  const ovh = ls.filter((l) => l.cls === "expense" && !l.direct);
  const sum = (xs: PnlLine[]) => xs.reduce((s, l) => s + l.minor, 0n);
  const r = sum(rev);
  const c = sum(cos);
  const o = sum(ovh);
  return {
    revenue: { rows: group(rev), total: dec(r, base), minor: r },
    costOfSales: { rows: group(cos), total: dec(c, base), minor: c },
    grossProfit: dec(r - c, base), grossProfitMinor: r - c,
    overhead: { rows: group(ovh), total: dec(o, base), minor: o },
    operatingProfit: dec(r - c - o, base), operatingProfitMinor: r - c - o,
  };
}

export async function profitAndLoss(ctx: WorkspaceContext, q: { from: string; to: string; basis?: "accrual" | "cash"; by?: DimensionKind | null }) {
  assertPermission(ctx, "reports:read");
  if (q.from > q.to) throw invalid("from", "The start date must be on or before the end date");
  if (daysInRange(q.from, q.to) > 7320) throw invalid("from", "Choose twenty years or less");
  const basis = q.basis ?? "accrual";
  const { base } = await workspaceMoneySettings(ctx);
  const ls = basis === "cash" ? await cashLines(ctx, q.from, q.to) : await accrualLines(ctx, q.from, q.to);
  const total = summarize(ls, base);
  // Reconciliation (accrual): the P&L equals income − expense of every journal line in the period.
  let reconciles: boolean | null = null;
  if (basis === "accrual") {
    const [chk] = (await getDb().execute(sql`
      select coalesce(sum(case when la.account_class = 'income' then (case when l.direction = 'credit' then 1 else -1 end) else (case when l.direction = 'debit' then -1 else 1 end) end * l.functional_amount_minor), 0)::text as net
      from journal_entry_lines l
      join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
      join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
      join ledger_accounts la on la.id = l.ledger_account_id and la.tenant_id = l.tenant_id
      where l.tenant_id = ${ctx.tenantId} and e.status = 'posted' and e.reversal_of_entry_id is null and e.finalized_at is not null
        and t.status in ('posted', 'reconciled') and t.kind <> 'transfer' and la.account_class in ('income', 'expense')
        and e.entry_date >= ${q.from} and e.entry_date <= ${q.to}`)) as unknown as { net: string }[];
    reconciles = BigInt(chk.net) === total.operatingProfitMinor;
  }
  let byDimension: null | { id: string | null; name: string | null; revenue: string; costOfSales: string; grossProfit: string; overhead: string; operatingProfit: string }[] = null;
  if (q.by) {
    const dims = (await listDimensions(ctx)).filter((d) => d.kind === q.by);
    const key = (l: PnlLine) => (q.by === "project" ? l.project : l.costCenter);
    const ids = [...dims.map((d) => d.id), null];
    byDimension = ids
      .map((id) => {
        const s = summarize(ls.filter((l) => key(l) === id), base);
        return { id, name: id ? dims.find((d) => d.id === id)!.name : null, revenue: s.revenue.total, costOfSales: s.costOfSales.total, grossProfit: s.grossProfit, overhead: s.overhead.total, operatingProfit: s.operatingProfit, _any: s.revenue.minor !== 0n || s.costOfSales.minor !== 0n || s.overhead.minor !== 0n };
      })
      .filter((x) => x.id !== null || x._any)
      .map((x) => ({ id: x.id, name: x.name, revenue: x.revenue, costOfSales: x.costOfSales, grossProfit: x.grossProfit, overhead: x.overhead, operatingProfit: x.operatingProfit }));
  }
  const strip = (x: { total: string; rows: { categoryId: string | null; nameAr: string; nameEn: string; total: string }[] }) => ({ total: x.total, rows: x.rows.map((r) => ({ categoryId: r.categoryId, nameAr: r.nameAr, nameEn: r.nameEn, total: r.total })) });
  return {
    from: q.from, to: q.to, basis, currency: base,
    label: basis === "cash" ? "أساس نقدي: ما قُبض ودُفع فعلًا" : "أساس الاستحقاق: ما صدر واعتُمد",
    revenue: strip(total.revenue), costOfSales: strip(total.costOfSales), grossProfit: total.grossProfit,
    overhead: strip(total.overhead), operatingProfit: total.operatingProfit, netProfit: total.operatingProfit,
    reconciles, byDimension,
  };
}

// ------------------------------------------------------------------ balance sheet (F17)

export async function balanceSheet(ctx: WorkspaceContext, asOf: string) {
  const b = await balanceSheetComparison(ctx, asOf, asOf);
  const pick = (s: { rows: { code: string; nameAr: string; nameEn: string; b: string }[]; b: string }) => ({ rows: s.rows.map((r) => ({ code: r.code, nameAr: r.nameAr, nameEn: r.nameEn, amount: r.b })), total: s.b });
  return { asOf, currency: b.currency, assets: pick(b.assets), liabilities: pick(b.liabilities), equity: { ...pick(b.equity), currentEarnings: b.equity.earnings.b }, balanced: b.balanced };
}

// ------------------------------------------------------------------ VAT summary (F14, partial)

export async function vatSummary(ctx: WorkspaceContext, from: string, to: string) {
  assertPermission(ctx, "reports:read");
  const { base } = await workspaceMoneySettings(ctx);
  const rows = (await getDb().execute(sql`
    select la.system_key as k, sum(case when l.direction = 'credit' then l.functional_amount_minor else -l.functional_amount_minor end)::text as net
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    join ledger_accounts la on la.id = l.ledger_account_id and la.tenant_id = l.tenant_id
    where l.tenant_id = ${ctx.tenantId} and e.status = 'posted' and e.reversal_of_entry_id is null and e.finalized_at is not null
      and t.status in ('posted', 'reconciled') and la.system_key in ('vat_payable', 'vat_recoverable')
      and e.entry_date >= ${from} and e.entry_date <= ${to}
    group by la.system_key`)) as unknown as { k: string; net: string }[];
  const output = BigInt(rows.find((r) => r.k === "vat_payable")?.net ?? "0");
  const input = -BigInt(rows.find((r) => r.k === "vat_recoverable")?.net ?? "0");
  return { from, to, currency: base, outputVat: dec(output, base), inputVat: dec(input, base), netPayable: dec(output - input, base), note: "من الفواتير والفواتير الواردة المعتمدة فقط؛ لا تُفترض ضريبة بدون نسبة على السطر." };
}
