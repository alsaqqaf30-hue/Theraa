import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { isCurrencyCode, Money } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, resolveWorkspaceAccess, type WorkspaceContext } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { categories, financialAccounts, groupLinks, journalEntries, journalEntryLines, memberships, personalWorkspaces, transactions, users } from "../db/schema";
import { AppError, conflict, notFound, validationFailed } from "../errors";
import { accountForPosting, createAccount, postCapturedTransaction, workspaceMoneySettings, type CreateAccountInput } from "./ledger";

/**
 * M24-F07 family workspace / M02-F09 household.
 *
 * Founder decision 2026-12-07: a separate family space where each account or category is shared or
 * private. Shared items live in the family space (every member with read access sees them). Private
 * items live in the member's own personal space, which can never be shared, so another member cannot
 * reach them through any page, API, report, export or the AI agent: the existing tenant isolation is
 * what keeps them private. Money moves from a private account into the family pot as a linked
 * contribution (an expense "family support" in the personal space, income "member contributions" in
 * the family space, linked so the combined view does not count it twice).
 */

export type Visibility = "shared" | "private";

function onlyHousehold(ctx: WorkspaceContext) {
  if (ctx.kind !== "household") throw conflict("Available in family workspaces only");
}

export async function personalWorkspaceId(userId: string): Promise<string | null> {
  const [p] = await getDb().select({ id: personalWorkspaces.tenantId }).from(personalWorkspaces).where(eq(personalWorkspaces.ownerUserId, userId)).limit(1);
  return p?.id ?? null;
}

/** The member's own personal space, where private items go. */
export async function personalContextFor(userId: string): Promise<WorkspaceContext> {
  const [p] = await getDb().select({ id: personalWorkspaces.tenantId }).from(personalWorkspaces).where(eq(personalWorkspaces.ownerUserId, userId)).limit(1);
  const ctx = p ? await resolveWorkspaceAccess(userId, p.id) : null;
  if (!ctx) throw new AppError("CONFLICT", 409, "Create your personal space first; private items are kept there");
  return ctx;
}

/** Adds an account to the family (shared) or to the member's personal space (private). */
export async function createHouseholdAccount(ctx: WorkspaceContext, input: CreateAccountInput, visibility: Visibility, request?: RequestMeta) {
  onlyHousehold(ctx);
  assertPermission(ctx, "accounts:write");
  if (visibility === "private") {
    const personal = await personalContextFor(ctx.userId);
    const account = await createAccount(personal, input, request);
    return { account, workspaceId: personal.tenantId, visibility };
  }
  const account = await createAccount(ctx, input, request);
  return { account, workspaceId: ctx.tenantId, visibility };
}

async function categoryByKey(tenantId: string, key: string) {
  const [c] = await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, tenantId), eq(categories.systemKey, key))).limit(1);
  return c?.id ?? null;
}

export interface ContributionInput {
  fromAccountId: string; // an account in the member's personal space
  toAccountId: string; // a shared account in the family space
  amount: string;
  date: string;
  note?: string | null;
}

/** Moves the member's own money into the family pot: two posted entries, one link. */
export async function contribute(ctx: WorkspaceContext, input: ContributionInput, request?: RequestMeta) {
  onlyHousehold(ctx);
  assertPermission(ctx, "transactions:post");
  const personal = await personalContextFor(ctx.userId);
  const { base } = await workspaceMoneySettings(ctx);
  if (!isCurrencyCode(base)) throw conflict("Unsupported currency");
  let amountMinor: bigint;
  try {
    amountMinor = Money.parse(input.amount, base).amountMinor;
  } catch {
    throw validationFailed([{ path: ["amount"], message: "Enter a valid amount" }]);
  }
  if (amountMinor <= 0n) throw validationFailed([{ path: ["amount"], message: "Amount must be positive" }]);
  const fromCat = await categoryByKey(personal.tenantId, "family_support");
  const toCat = await categoryByKey(ctx.tenantId, "member_contributions");
  if (!fromCat || !toCat) throw conflict("Contribution categories are missing");
  const db = getDb();
  return db.transaction(async (tx) => {
    const from = await accountForPosting(tx, personal, input.fromAccountId, "fromAccountId");
    const to = await accountForPosting(tx, ctx, input.toAccountId, "toAccountId");
    if (from.currency !== base || to.currency !== base) throw validationFailed([{ path: ["fromAccountId"], message: `Both accounts must be in ${base}`, code: "currency_mismatch" }]);
    const note = input.note?.trim() || null;
    const out = await postCapturedTransaction(tx, personal, {
      id: randomUUID(), kind: "expense", amountMinor, currency: base, occurredOn: input.date, categoryId: fromCat,
      financialAccountId: from.id, description: note ?? "مساهمة في مساحة الأسرة", fxRate: null, channel: "household",
    });
    const inn = await postCapturedTransaction(tx, ctx, {
      id: randomUUID(), kind: "income", amountMinor, currency: base, occurredOn: input.date, categoryId: toCat,
      financialAccountId: to.id, description: note ?? "مساهمة عضو", fxRate: null, channel: "household",
    });
    const [link] = await tx
      .insert(groupLinks)
      .values({ userId: ctx.userId, kind: "transfer", aTenantId: personal.tenantId, aTransactionId: out.transactionId, bTenantId: ctx.tenantId, bTransactionId: inn.transactionId, note: "household_contribution" })
      .returning({ id: groupLinks.id });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "household.contribution", entityType: "transaction", entityId: inn.transactionId, after: { amountMinor: amountMinor.toString(), currency: base }, request });
    return { personalTransactionId: out.transactionId, householdTransactionId: inn.transactionId, linkId: link.id };
  });
}

const fmtMinor = (m: bigint, currency: string) => (isCurrencyCode(currency) ? Money.ofMinor(m, currency).toDecimalString() : m.toString());

/** Family overview for a month: who paid shared costs, who put money in, by category. Needs reports:read. */
export async function householdOverview(ctx: WorkspaceContext, month: string) {
  onlyHousehold(ctx);
  assertPermission(ctx, "reports:read");
  const db = getDb();
  const { base } = await workspaceMoneySettings(ctx);
  const from = `${month}-01`;
  const d = new Date(`${from}T00:00:00Z`);
  const to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const rows = await db
    .select({
      userId: transactions.createdByUserId,
      kind: transactions.kind,
      categoryId: journalEntryLines.categoryId,
      catKind: categories.kind,
      catKey: categories.systemKey,
      nameAr: categories.nameAr,
      nameEn: categories.nameEn,
      direction: journalEntryLines.direction,
      amount: sql<string>`sum(${journalEntryLines.functionalAmountMinor})`,
    })
    .from(journalEntryLines)
    .innerJoin(journalEntries, and(eq(journalEntries.id, journalEntryLines.journalEntryId), eq(journalEntries.tenantId, journalEntryLines.tenantId)))
    .innerJoin(transactions, and(eq(transactions.id, journalEntries.transactionId), eq(transactions.tenantId, journalEntries.tenantId)))
    .innerJoin(categories, and(eq(categories.id, journalEntryLines.categoryId), eq(categories.tenantId, journalEntryLines.tenantId)))
    .where(
      and(
        eq(journalEntryLines.tenantId, ctx.tenantId),
        inArray(transactions.status, ["posted", "reconciled"]),
        gte(journalEntries.entryDate, from),
        lt(journalEntries.entryDate, to),
      ),
    )
    .groupBy(transactions.createdByUserId, transactions.kind, journalEntryLines.categoryId, categories.kind, categories.systemKey, categories.nameAr, categories.nameEn, journalEntryLines.direction);
  const members = await db
    .select({ userId: memberships.userId, role: memberships.role, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.tenantId, ctx.tenantId), eq(memberships.status, "active")))
    .orderBy(memberships.createdAt);
  const per = new Map<string, { paid: bigint; contributed: bigint }>();
  const cats = new Map<string, { nameAr: string; nameEn: string; amount: bigint }>();
  let spent = 0n;
  let contributed = 0n;
  for (const r of rows) {
    const amt = BigInt(r.amount);
    // Expense lines are debits; a reversal (void) posts the mirror credit, which nets out here.
    const signed = r.catKind === "expense" ? (r.direction === "debit" ? amt : -amt) : r.direction === "credit" ? amt : -amt;
    const who = r.userId ?? "unknown";
    const m = per.get(who) ?? { paid: 0n, contributed: 0n };
    if (r.catKind === "expense") {
      m.paid += signed;
      spent += signed;
      const c = cats.get(r.categoryId!) ?? { nameAr: r.nameAr, nameEn: r.nameEn, amount: 0n };
      c.amount += signed;
      cats.set(r.categoryId!, c);
    } else if (r.catKey === "member_contributions") {
      m.contributed += signed;
      contributed += signed;
    }
    per.set(who, m);
  }
  const shared = await db.select({ id: financialAccounts.id }).from(financialAccounts).where(and(eq(financialAccounts.tenantId, ctx.tenantId), sql`${financialAccounts.archivedAt} is null`));
  return {
    month,
    currency: base,
    sharedAccounts: shared.length,
    spent: fmtMinor(spent, base),
    contributed: fmtMinor(contributed, base),
    members: members.map((m) => {
      const v = per.get(m.userId) ?? { paid: 0n, contributed: 0n };
      return { userId: m.userId, name: m.name, role: m.role, isYou: m.userId === ctx.userId, paid: fmtMinor(v.paid, base), contributed: fmtMinor(v.contributed, base) };
    }),
    categories: [...cats.entries()]
      .filter(([, c]) => c.amount !== 0n)
      .sort((a, b) => (b[1].amount > a[1].amount ? 1 : -1))
      .map(([id, c]) => ({ categoryId: id, nameAr: c.nameAr, nameEn: c.nameEn, amount: fmtMinor(c.amount, base) })),
  };
}

export async function assertHouseholdWorkspace(userId: string, workspaceId: string) {
  const ctx = await resolveWorkspaceAccess(userId, workspaceId);
  if (!ctx) throw notFound("Workspace not found");
  onlyHousehold(ctx);
  return ctx;
}
