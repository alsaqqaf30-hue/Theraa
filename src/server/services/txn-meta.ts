import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { duplicateExceptions, transactions, transactionTags } from "../db/schema";
import { notFound, validationFailed } from "../errors";
import { workspaceMoneySettings } from "./ledger";
import { searchTransactions, type TxnListRow } from "./ledger-ops";

/**
 * Tags and notes (M06-F14) and duplicate review (M06-F17). Neither touches the
 * journal: tags/notes are labels on the transaction, and "keep both" only
 * records that a flagged pair is legitimate. Removing a real duplicate uses
 * the normal void flow (reversal entry, audit).
 */

export const MAX_TAGS = 10;

export function normalizeTags(input: string[]): string[] {
  const out: string[] = [];
  for (const raw of input) {
    const tag = raw.normalize("NFKC").trim().replace(/^#+/, "").replace(/\s+/g, " ").toLowerCase().slice(0, 30).trim();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  if (out.length > MAX_TAGS) throw validationFailed([{ path: ["tags"], message: `At most ${MAX_TAGS} tags`, code: "too_many" }]);
  return out;
}

export async function tagsFor(ctx: WorkspaceContext, ids: string[], db: DbExecutor = getDb()): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (ids.length === 0) return map;
  const rows = await db.select().from(transactionTags).where(and(eq(transactionTags.tenantId, ctx.tenantId), inArray(transactionTags.transactionId, ids))).orderBy(transactionTags.tag);
  for (const r of rows) map.set(r.transactionId, [...(map.get(r.transactionId) ?? []), r.tag]);
  return map;
}

export async function workspaceTags(ctx: WorkspaceContext) {
  assertPermission(ctx, "transactions:read");
  return getDb()
    .select({ tag: transactionTags.tag, count: sql<number>`count(*)::int` })
    .from(transactionTags)
    .where(eq(transactionTags.tenantId, ctx.tenantId))
    .groupBy(transactionTags.tag)
    .orderBy(sql`count(*) desc`, transactionTags.tag)
    .limit(50);
}

export async function setTransactionMeta(ctx: WorkspaceContext, id: string, input: { notes?: string | null; tags?: string[] }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  const tags = input.tags ? normalizeTags(input.tags) : undefined;
  return getDb().transaction(async (tx) => {
    const [t] = await tx.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.tenantId, ctx.tenantId))).for("update");
    if (!t) throw notFound("Transaction not found");
    const before = { notes: t.notes, tags: (await tagsFor(ctx, [id], tx)).get(id) ?? [] };
    if (input.notes !== undefined) {
      const notes = input.notes?.trim().slice(0, 1000) || null;
      await tx.update(transactions).set({ notes, updatedAt: new Date() }).where(eq(transactions.id, id));
    }
    if (tags) {
      await tx.delete(transactionTags).where(and(eq(transactionTags.tenantId, ctx.tenantId), eq(transactionTags.transactionId, id)));
      if (tags.length) await tx.insert(transactionTags).values(tags.map((tag) => ({ tenantId: ctx.tenantId, transactionId: id, tag })));
    }
    const after = { notes: input.notes !== undefined ? input.notes?.trim().slice(0, 1000) || null : t.notes, tags: tags ?? before.tags };
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "transaction.meta_updated", entityType: "transaction", entityId: id, before, after, request });
    return after;
  });
}

export interface DuplicateGroup {
  key: string;
  items: Pick<TxnListRow, "id" | "kind" | "date" | "description" | "amountMinor" | "currency" | "accountName" | "categoryNamesAr" | "categoryNamesEn" | "channel">[];
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Probable duplicates: same kind, account, date, amount and currency among live entries of the last `days` days. */
export async function findDuplicates(ctx: WorkspaceContext, days = 90): Promise<DuplicateGroup[]> {
  assertPermission(ctx, "transactions:read");
  const { timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const rows: TxnListRow[] = [];
  for (let page = 1; page <= 20; page++) {
    const r = await searchTransactions(ctx, { from: addDays(today, -days), to: today, pageSize: 100, page, sort: "date_desc" });
    rows.push(...r.items.filter((x) => (x.status === "posted" || x.status === "reconciled") && (x.kind === "expense" || x.kind === "income")));
    if (page >= r.pages) break;
  }
  const exceptions = new Set(
    (await getDb().select({ a: duplicateExceptions.aId, b: duplicateExceptions.bId }).from(duplicateExceptions).where(eq(duplicateExceptions.tenantId, ctx.tenantId))).map((e) => `${e.a}|${e.b}`),
  );
  const groups = new Map<string, TxnListRow[]>();
  for (const r of rows) {
    const key = [r.kind, r.financialAccountId ?? "-", r.date, r.amountMinor.toString(), r.currency].join(":");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: DuplicateGroup[] = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    // Keep the group only while some pair in it has not been confirmed as legitimate.
    const open = list.some((a, i) => list.slice(i + 1).some((b) => !exceptions.has(pairKey(a.id, b.id))));
    if (!open) continue;
    out.push({
      key,
      items: list.map((x) => ({ id: x.id, kind: x.kind, date: x.date, description: x.description, amountMinor: x.amountMinor, currency: x.currency, accountName: x.accountName, categoryNamesAr: x.categoryNamesAr, categoryNamesEn: x.categoryNamesEn, channel: x.channel })),
    });
  }
  return out.sort((a, b) => (a.items[0].date < b.items[0].date ? 1 : -1));
}

/** "Keep both": confirms every pair among these transactions as legitimate. No ledger change. */
export async function keepAsNotDuplicates(ctx: WorkspaceContext, ids: string[], request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  const uniq = [...new Set(ids)];
  if (uniq.length < 2) throw validationFailed([{ path: ["ids"], message: "Choose at least two transactions", code: "too_small" }]);
  const found = await getDb().select({ id: transactions.id }).from(transactions).where(and(eq(transactions.tenantId, ctx.tenantId), inArray(transactions.id, uniq)));
  if (found.length !== uniq.length) throw notFound("Transaction not found");
  const pairs = uniq.flatMap((a, i) => uniq.slice(i + 1).map((b) => (a < b ? { aId: a, bId: b } : { aId: b, bId: a })));
  await getDb().transaction(async (tx) => {
    await tx.insert(duplicateExceptions).values(pairs.map((p) => ({ tenantId: ctx.tenantId, ...p, decidedBy: ctx.userId }))).onConflictDoNothing();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "transaction.duplicates_kept", entityType: "transaction", entityId: uniq[0], after: { ids: uniq }, request });
  });
  return { kept: uniq.length };
}
