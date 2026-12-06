import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { ledgerAccounts, savingsGroupEvents, savingsGroups, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { accountForPosting, nextCode, parseAmountMinor, postTransaction, workspaceMoneySettings } from "./ledger";
import { addMonths, line } from "./loans";

/**
 * Rotating savings group «جمعية» (M18-F11).
 *
 * Every member pays the same amount each round; in your round you receive
 * members × amount. Your contributions move cash into a claim account
 * (asset: never an expense); your payout comes back out of it (cash: never
 * income). Before your turn the claim is what the group owes you; after it,
 * the account is negative: what you still owe. At the end it is zero.
 */

const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());

type Group = typeof savingsGroups.$inferSelect;
type Ev = typeof savingsGroupEvents.$inferSelect;

export interface SavingsGroupView {
  id: string;
  name: string;
  members: number;
  contribution: string;
  currency: string;
  startDate: string;
  myTurn: number;
  payout: string;
  expectedReceipt: { round: number; date: string; amount: string; received: boolean };
  rounds: { round: number; date: string; contributed: boolean; isMyTurn: boolean; overdue: boolean }[];
  contributedCount: number;
  remainingCommitments: string;
  /** Positive = the group owes you; negative = you owe the group (after your payout). */
  claim: string;
  claimMinor: bigint;
  state: "active" | "finished";
}

export function buildGroupView(g: Group, events: Ev[], live: Set<string>, today: string): SavingsGroupView {
  const cur = g.currency;
  const ok = events.filter((e) => live.has(e.transactionId));
  const paidRounds = new Set(ok.filter((e) => e.kind === "contribution").map((e) => e.round));
  const received = ok.some((e) => e.kind === "payout");
  const contributed = ok.filter((e) => e.kind === "contribution").reduce((s, e) => s + e.amountMinor, 0n);
  const paidOut = ok.filter((e) => e.kind === "payout").reduce((s, e) => s + e.amountMinor, 0n);
  const payout = g.contributionMinor * BigInt(g.members);
  const rounds = Array.from({ length: g.members }, (_, i) => {
    const date = addMonths(g.startDate, i);
    return { round: i + 1, date, contributed: paidRounds.has(i + 1), isMyTurn: i + 1 === g.myTurn, overdue: !paidRounds.has(i + 1) && date < today };
  });
  const claim = contributed - paidOut;
  return {
    id: g.id,
    name: g.name,
    members: g.members,
    contribution: dec(g.contributionMinor, cur),
    currency: cur,
    startDate: g.startDate,
    myTurn: g.myTurn,
    payout: dec(payout, cur),
    expectedReceipt: { round: g.myTurn, date: addMonths(g.startDate, g.myTurn - 1), amount: dec(payout, cur), received },
    rounds,
    contributedCount: paidRounds.size,
    remainingCommitments: dec(g.contributionMinor * BigInt(g.members - paidRounds.size), cur),
    claim: dec(claim, cur),
    claimMinor: claim,
    state: received && paidRounds.size === g.members ? "finished" : "active",
  };
}

async function liveIds(db: DbExecutor, tenantId: string, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const rows = await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.tenantId, tenantId), inArray(transactions.id, ids), inArray(transactions.status, ["posted", "reconciled"])));
  return new Set(rows.map((r) => r.id));
}

export async function listGroups(ctx: WorkspaceContext, db: DbExecutor = getDb()) {
  assertPermission(ctx, "budgets:read");
  const today = todayIn((await workspaceMoneySettings(ctx, db)).timezone);
  const groups = await db.select().from(savingsGroups).where(eq(savingsGroups.tenantId, ctx.tenantId)).orderBy(asc(savingsGroups.createdAt));
  if (!groups.length) return [];
  const events = await db.select().from(savingsGroupEvents).where(and(eq(savingsGroupEvents.tenantId, ctx.tenantId), inArray(savingsGroupEvents.groupId, groups.map((g) => g.id))));
  const live = await liveIds(db, ctx.tenantId, events.map((e) => e.transactionId));
  return groups.map((g) => buildGroupView(g, events.filter((e) => e.groupId === g.id), live, today));
}

export async function getGroup(ctx: WorkspaceContext, id: string) {
  const g = (await listGroups(ctx)).find((x) => x.id === id);
  if (!g) throw notFound("Savings group not found");
  return g;
}

export async function createGroup(
  ctx: WorkspaceContext,
  input: { name: string; members: number; contribution: string; currency: string; startDate: string; myTurn: number; cashAccountId: string },
  request?: RequestMeta,
) {
  assertPermission(ctx, "budgets:write");
  assertPermission(ctx, "transactions:post");
  if (input.myTurn < 1 || input.myTurn > input.members) throw invalid("myTurn", "Your turn must be between 1 and the number of members", "invalid");
  const id = await getDb().transaction(async (tx) => {
    const { base } = await workspaceMoneySettings(ctx, tx);
    if (input.currency !== base) throw invalid("currency", `Savings groups are recorded in the workspace currency (${base})`, "currency_mismatch");
    const amount = parseAmountMinor(input.contribution, base as CurrencyCode, "contribution");
    const acc = await accountForPosting(tx, ctx, input.cashAccountId, "cashAccountId");
    if (acc.currency !== base) throw invalid("cashAccountId", `Choose a ${base} account`, "currency_mismatch");
    const [root] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, ctx.tenantId), eq(ledgerAccounts.code, "1000")));
    const name = input.name.trim();
    const [la] = await tx
      .insert(ledgerAccounts)
      .values({ tenantId: ctx.tenantId, code: await nextCode(tx, ctx.tenantId, "16"), nameAr: `جمعية: ${name}`.slice(0, 120), nameEn: `Savings group: ${name}`.slice(0, 120), accountClass: "asset", parentId: root.id, currency: base })
      .returning({ id: ledgerAccounts.id });
    const [g] = await tx
      .insert(savingsGroups)
      .values({ tenantId: ctx.tenantId, name, members: input.members, contributionMinor: amount, currency: base, startDate: input.startDate, myTurn: input.myTurn, ledgerAccountId: la.id, cashAccountId: input.cashAccountId, createdByUserId: ctx.userId })
      .returning({ id: savingsGroups.id });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "savings_group.created", entityType: "savings_group", entityId: g.id, after: { members: input.members, contribution: input.contribution, myTurn: input.myTurn }, request });
    return g.id;
  });
  return getGroup(ctx, id);
}

async function lockGroup(tx: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [g] = await tx.select().from(savingsGroups).where(and(eq(savingsGroups.id, id), eq(savingsGroups.tenantId, ctx.tenantId))).for("update");
  if (!g) throw notFound("Savings group not found");
  return g;
}

/** Pays one round: cash → claim. Never an expense. Once per round. */
export async function contributeRound(ctx: WorkspaceContext, id: string, input: { round: number; date: string }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const g = await lockGroup(tx, ctx, id);
    if (input.round < 1 || input.round > g.members) throw invalid("round", "No such round", "not_found");
    const prior = await tx.select().from(savingsGroupEvents).where(and(eq(savingsGroupEvents.groupId, g.id), eq(savingsGroupEvents.kind, "contribution"), eq(savingsGroupEvents.round, input.round)));
    const live = await liveIds(tx, ctx.tenantId, prior.map((p) => p.transactionId));
    if (prior.some((p) => live.has(p.transactionId))) throw conflict("This round is already paid");
    const cur = g.currency as CurrencyCode;
    const acc = await accountForPosting(tx, ctx, g.cashAccountId, "cashAccountId");
    const posted = await postTransaction(tx, ctx, {
      kind: "adjustment",
      occurredOn: input.date,
      description: `جمعية ${g.name}: دفعة الدور ${input.round}`.slice(0, 200),
      amountMinor: g.contributionMinor,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { savingsGroupId: g.id, round: input.round },
      idempotencyKey: `jamiya-pay:${g.id}:${input.round}:${crypto.randomUUID()}`,
      lines: [line(g.ledgerAccountId, "debit", g.contributionMinor, cur), line(acc.ledgerAccountId, "credit", g.contributionMinor, cur)],
    });
    await tx.insert(savingsGroupEvents).values({ tenantId: ctx.tenantId, groupId: g.id, kind: "contribution", round: input.round, occurredOn: input.date, amountMinor: g.contributionMinor, transactionId: posted.transactionId });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "savings_group.contributed", entityType: "savings_group", entityId: g.id, after: { round: input.round }, request });
  });
  return getGroup(ctx, id);
}

/** Your payout: claim → cash, members × amount. Not income. Once. */
export async function receivePayout(ctx: WorkspaceContext, id: string, input: { date: string }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const g = await lockGroup(tx, ctx, id);
    const prior = await tx.select().from(savingsGroupEvents).where(and(eq(savingsGroupEvents.groupId, g.id), eq(savingsGroupEvents.kind, "payout")));
    const live = await liveIds(tx, ctx.tenantId, prior.map((p) => p.transactionId));
    if (prior.some((p) => live.has(p.transactionId))) throw conflict("The payout was already recorded");
    const cur = g.currency as CurrencyCode;
    const amount = g.contributionMinor * BigInt(g.members);
    const acc = await accountForPosting(tx, ctx, g.cashAccountId, "cashAccountId");
    const posted = await postTransaction(tx, ctx, {
      kind: "adjustment",
      occurredOn: input.date,
      description: `جمعية ${g.name}: استلام دوري`.slice(0, 200),
      amountMinor: amount,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { savingsGroupId: g.id, payout: true },
      idempotencyKey: `jamiya-payout:${g.id}:${crypto.randomUUID()}`,
      lines: [line(acc.ledgerAccountId, "debit", amount, cur), line(g.ledgerAccountId, "credit", amount, cur)],
    });
    await tx.insert(savingsGroupEvents).values({ tenantId: ctx.tenantId, groupId: g.id, kind: "payout", round: g.myTurn, occurredOn: input.date, amountMinor: amount, transactionId: posted.transactionId });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "savings_group.payout", entityType: "savings_group", entityId: g.id, after: { amount: dec(amount, cur) }, request });
  });
  return getGroup(ctx, id);
}
