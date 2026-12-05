import "server-only";
import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { budgetStatus, monthToDate, nextMonthDate, type BudgetStatus } from "@/lib/budget/status";
import { DecimalFormatError, Money, PrecisionError, isCurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import {
  categories,
  categoryBudgets,
  journalEntries,
  journalEntryLines,
  ledgerAccounts,
  tenants,
  transactions,
} from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import type { CreateBudgetInput, UpdateBudgetInput } from "../validation/budget";

/** Largest budget accepted: 10^13 minor units (100 billion AED). */
const MAX_BUDGET_MINOR = 10n ** 13n;

export interface BudgetView extends BudgetStatus {
  id: string;
  categoryId: string;
  categoryNameAr: string;
  categoryNameEn: string;
  month: string; // YYYY-MM
  currency: string;
  version: number;
  updatedAt: string;
}

async function baseCurrencyOf(ctx: WorkspaceContext, db: DbExecutor) {
  const [row] = await db.select({ c: tenants.baseCurrency }).from(tenants).where(eq(tenants.id, ctx.tenantId));
  if (!row || !isCurrencyCode(row.c)) throw notFound("Workspace not found");
  return row.c;
}

function parseAmount(input: string, currency: Parameters<typeof Money.parse>[1]): bigint {
  let m: Money;
  try {
    m = Money.parse(input, currency);
  } catch (err) {
    if (err instanceof DecimalFormatError || err instanceof PrecisionError) {
      throw validationFailed([{ path: ["amount"], message: err.message, code: "invalid_amount" }]);
    }
    throw err;
  }
  if (m.amountMinor <= 0n) throw validationFailed([{ path: ["amount"], message: "Amount must be greater than zero", code: "too_small" }]);
  if (m.amountMinor > MAX_BUDGET_MINOR) throw validationFailed([{ path: ["amount"], message: "Amount is too large", code: "too_big" }]);
  return m.amountMinor;
}

/** The category must be an active expense category of THIS workspace. */
async function assertBudgetableCategory(ctx: WorkspaceContext, categoryId: string, db: DbExecutor) {
  const [cat] = await db
    .select({ kind: categories.kind, archivedAt: categories.archivedAt })
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.tenantId, ctx.tenantId)));
  if (!cat) throw validationFailed([{ path: ["categoryId"], message: "Category not found in this workspace", code: "not_found" }]);
  if (cat.kind !== "expense") throw validationFailed([{ path: ["categoryId"], message: "Only expense categories can have a budget", code: "invalid_category" }]);
  if (cat.archivedAt) throw validationFailed([{ path: ["categoryId"], message: "Category is archived", code: "invalid_category" }]);
}

/**
 * Actual spend per category for one month, in the workspace base currency.
 *
 * Counted: lines on EXPENSE ledger accounts that carry a category, belonging to
 * a finalized journal entry that is still `posted` (not reversed, not itself a
 * reversal) and linked to a transaction whose status is `posted` or
 * `reconciled` (a reconciled transaction is a posted one matched to a
 * statement). Excluded: drafts, pending, void, and `transfer` transactions.
 * Uses the stored `functional_amount_minor` (base-currency amount fixed at
 * posting with its historical FX snapshot); no new exchange rate is fetched.
 * Debits add, credits (refunds) subtract. The month is the entry date.
 *
 * Returns spend keyed by category id plus each category's parent, so a parent
 * budget can roll up its subcategories (M12-F07).
 */
async function spendByCategory(ctx: WorkspaceContext, month: string, db: DbExecutor) {
  const rows = await db
    .select({
      categoryId: journalEntryLines.categoryId,
      parentId: categories.parentId,
      spent: sql<string>`coalesce(sum(case when ${journalEntryLines.direction} = 'debit' then ${journalEntryLines.functionalAmountMinor} else -${journalEntryLines.functionalAmountMinor} end), 0)::text`,
    })
    .from(journalEntryLines)
    .innerJoin(
      journalEntries,
      and(eq(journalEntries.id, journalEntryLines.journalEntryId), eq(journalEntries.tenantId, journalEntryLines.tenantId)),
    )
    .innerJoin(
      transactions,
      and(eq(transactions.id, journalEntries.transactionId), eq(transactions.tenantId, journalEntries.tenantId)),
    )
    .innerJoin(
      ledgerAccounts,
      and(eq(ledgerAccounts.id, journalEntryLines.ledgerAccountId), eq(ledgerAccounts.tenantId, journalEntryLines.tenantId)),
    )
    .innerJoin(categories, and(eq(categories.id, journalEntryLines.categoryId), eq(categories.tenantId, journalEntryLines.tenantId)))
    .where(
      and(
        eq(journalEntryLines.tenantId, ctx.tenantId),
        eq(journalEntries.status, "posted"),
        sql`${journalEntries.reversalOfEntryId} is null`,
        sql`${journalEntries.finalizedAt} is not null`,
        inArray(transactions.status, ["posted", "reconciled"]),
        sql`${transactions.kind} <> 'transfer'`,
        eq(ledgerAccounts.accountClass, "expense"),
        gte(journalEntries.entryDate, monthToDate(month)),
        lt(journalEntries.entryDate, nextMonthDate(month)),
      ),
    )
    .groupBy(journalEntryLines.categoryId, categories.parentId);
  return rows.map((r) => ({ categoryId: r.categoryId!, parentId: r.parentId, spent: BigInt(r.spent) }));
}

function spentFor(categoryId: string, spend: Awaited<ReturnType<typeof spendByCategory>>): bigint {
  let total = 0n;
  for (const s of spend) if (s.categoryId === categoryId || s.parentId === categoryId) total += s.spent;
  return total;
}

const toMonth = (d: string) => d.slice(0, 7);

/** All budgets of the workspace for one month, each with its live actuals. */
export async function listBudgets(ctx: WorkspaceContext, month: string, db: DbExecutor = getDb()): Promise<BudgetView[]> {
  assertPermission(ctx, "budgets:read");
  const start = monthToDate(month);
  const rows = await db
    .select({ b: categoryBudgets, nameAr: categories.nameAr, nameEn: categories.nameEn, sortOrder: categories.sortOrder })
    .from(categoryBudgets)
    .innerJoin(categories, and(eq(categories.id, categoryBudgets.categoryId), eq(categories.tenantId, categoryBudgets.tenantId)))
    .where(and(eq(categoryBudgets.tenantId, ctx.tenantId), eq(categoryBudgets.month, start)))
    .orderBy(asc(categories.sortOrder), asc(categories.nameEn));
  if (rows.length === 0) return [];
  const spend = await spendByCategory(ctx, month, db);
  return rows.map(({ b, nameAr, nameEn }) => ({
    id: b.id,
    categoryId: b.categoryId,
    categoryNameAr: nameAr,
    categoryNameEn: nameEn,
    month: toMonth(b.month),
    currency: b.currency,
    version: b.version,
    updatedAt: b.updatedAt.toISOString(),
    ...budgetStatus(b.amountMinor, spentFor(b.categoryId, spend)),
  }));
}

async function getBudget(ctx: WorkspaceContext, id: string, db: DbExecutor): Promise<BudgetView> {
  const [row] = await db
    .select({ month: categoryBudgets.month })
    .from(categoryBudgets)
    .where(and(eq(categoryBudgets.id, id), eq(categoryBudgets.tenantId, ctx.tenantId)));
  if (!row) throw notFound("Budget not found");
  const view = (await listBudgets(ctx, toMonth(row.month), db)).find((b) => b.id === id);
  if (!view) throw notFound("Budget not found");
  return view;
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  const c = e?.cause ?? e;
  return c?.code === "23505" && c?.constraint_name === constraint;
}

const DUPLICATE = "category_budgets_tenant_category_month_key";
const duplicateConflict = () => conflict("A budget for this category and month already exists");

export async function createBudget(ctx: WorkspaceContext, input: CreateBudgetInput, request?: RequestMeta): Promise<BudgetView> {
  assertPermission(ctx, "budgets:write");
  try {
    return await getDb().transaction(async (tx) => {
      await assertBudgetableCategory(ctx, input.categoryId, tx);
      const currency = await baseCurrencyOf(ctx, tx);
      const amountMinor = parseAmount(input.amount, currency);
      const [created] = await tx
        .insert(categoryBudgets)
        .values({
          tenantId: ctx.tenantId,
          categoryId: input.categoryId,
          month: monthToDate(input.month),
          amountMinor,
          currency,
          createdByUserId: ctx.userId,
        })
        .returning({ id: categoryBudgets.id });
      const after = await getBudget(ctx, created.id, tx);
      await recordAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "budget.created",
        entityType: "category_budget",
        entityId: created.id,
        after: { categoryId: after.categoryId, month: after.month, amountMinor: after.budgetMinor.toString(), currency },
        request,
      });
      return after;
    });
  } catch (err) {
    if (isUniqueViolation(err, DUPLICATE)) throw duplicateConflict();
    throw err;
  }
}

/** Edits amount, month or category with optimistic locking (stale version → 409). */
export async function updateBudget(
  ctx: WorkspaceContext,
  id: string,
  input: UpdateBudgetInput,
  request?: RequestMeta,
): Promise<BudgetView> {
  assertPermission(ctx, "budgets:write");
  try {
    return await getDb().transaction(async (tx) => {
      const before = await getBudget(ctx, id, tx);
      const patch: Partial<typeof categoryBudgets.$inferInsert> = {};
      if (input.categoryId !== undefined && input.categoryId !== before.categoryId) {
        await assertBudgetableCategory(ctx, input.categoryId, tx);
        patch.categoryId = input.categoryId;
      }
      if (input.month !== undefined) patch.month = monthToDate(input.month);
      if (input.amount !== undefined) {
        const currency = await baseCurrencyOf(ctx, tx);
        patch.amountMinor = parseAmount(input.amount, currency);
      }
      const updated = await tx
        .update(categoryBudgets)
        .set({ ...patch, version: sql`${categoryBudgets.version} + 1`, updatedAt: new Date() })
        .where(and(eq(categoryBudgets.id, id), eq(categoryBudgets.tenantId, ctx.tenantId), eq(categoryBudgets.version, input.version)))
        .returning({ id: categoryBudgets.id });
      if (updated.length === 0) throw conflict("Budget was modified by someone else; reload and try again");
      const after = await getBudget(ctx, id, tx);
      await recordAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "budget.updated",
        entityType: "category_budget",
        entityId: id,
        before: { categoryId: before.categoryId, month: before.month, amountMinor: before.budgetMinor.toString() },
        after: { categoryId: after.categoryId, month: after.month, amountMinor: after.budgetMinor.toString() },
        request,
      });
      return after;
    });
  } catch (err) {
    if (isUniqueViolation(err, DUPLICATE)) throw duplicateConflict();
    throw err;
  }
}
