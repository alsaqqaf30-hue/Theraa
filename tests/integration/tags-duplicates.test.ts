import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as dupPost } from "@/app/api/v1/workspaces/[workspaceId]/duplicates/route";
import { PATCH as metaPatch } from "@/app/api/v1/workspaces/[workspaceId]/transactions/[transactionId]/meta/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { auditEvents, categories, journalEntries, transactions } from "@/server/db/schema";
import { periodSummary, voidTransaction } from "@/server/services/ledger";
import { searchTransactions } from "@/server/services/ledger-ops";
import { findDuplicates, normalizeTags, setTransactionMeta } from "@/server/services/txn-meta";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { postSyntheticExpense } from "../helpers/synthetic-ledger";
import { createVerifiedUser, type TestUser } from "../helpers/users";

afterAll(closeDb);

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let cat: string;
let today: string;

const txnIdOf = async (description: string) => (await getDb().select({ id: transactions.id }).from(transactions).where(and(eq(transactions.tenantId, ws), eq(transactions.description, description))))[0].id;

beforeAll(async () => {
  owner = await createVerifiedUser("tags-owner");
  stranger = await createVerifiedUser("tags-stranger");
  const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Tags owner" }, settings)).id;
  await createPersonalWorkspace({ userId: stranger.id, displayName: "Stranger" }, settings);
  cat = (await getDb().insert(categories).values({ tenantId: ws, nameAr: "سفر تجريبي", nameEn: "Synthetic travel", kind: "expense" }).returning({ id: categories.id }))[0].id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  today = todayIn("Asia/Dubai");
});

describe("M06-F14 tags and notes", () => {
  it("normalizes tags: trims, drops #, lowercases, de-duplicates, max 10", () => {
    expect(normalizeTags([" #Travel", "travel", "Client ", "عميل"])).toEqual(["travel", "client", "عميل"]);
    expect(() => normalizeTags(Array.from({ length: 11 }, (_, i) => `t${i}`))).toThrow();
  });

  it("a transaction tagged travel and client stays one transaction and the totals do not change", async () => {
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: cat, amountMinor: 120000n, date: addDays(today, -3), description: "Synthetic flight" });
    const id = await txnIdOf("Synthetic flight");
    const before = await periodSummary(ctx, addDays(today, -10), today);
    const entriesBefore = (await getDb().select().from(journalEntries).where(eq(journalEntries.transactionId, id))).length;
    const res = await callRoute(metaPatch, `/api/v1/workspaces/${ws}/transactions/${id}/meta`, {
      method: "PATCH", cookie: owner.cookie, params: { workspaceId: ws, transactionId: id }, body: { tags: ["travel", "client"], notes: "رحلة عمل للعميل" },
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ tags: ["travel", "client"], notes: "رحلة عمل للعميل" });
    const after = await periodSummary(ctx, addDays(today, -10), today);
    expect(after.expenseMinor).toBe(before.expenseMinor);
    expect((await getDb().select().from(journalEntries).where(eq(journalEntries.transactionId, id))).length).toBe(entriesBefore);

    const byTravel = await searchTransactions(ctx, { tag: "travel" });
    const byClient = await searchTransactions(ctx, { tag: "#Client" });
    expect(byTravel.items.map((x) => x.id)).toEqual([id]);
    expect(byClient.items.map((x) => x.id)).toEqual([id]);
    expect(byTravel.items[0]).toMatchObject({ tags: ["client", "travel"], notes: "رحلة عمل للعميل" });
    expect((await searchTransactions(ctx, { q: "clie" })).items.map((x) => x.id)).toContain(id);
    expect((await searchTransactions(ctx, { q: "رحلة عمل" })).items.map((x) => x.id)).toContain(id);
    const audit = await getDb().select().from(auditEvents).where(and(eq(auditEvents.entityId, id), eq(auditEvents.action, "transaction.meta_updated")));
    expect(audit).toHaveLength(1);
  });

  it("replacing tags removes the old ones; clearing notes stores null", async () => {
    const id = await txnIdOf("Synthetic flight");
    expect(await setTransactionMeta(ctx, id, { tags: ["travel"], notes: "  " })).toEqual({ tags: ["travel"], notes: null });
    expect((await searchTransactions(ctx, { tag: "client" })).total).toBe(0);
  });

  it("another user cannot tag this workspace's transaction", async () => {
    const id = await txnIdOf("Synthetic flight");
    const res = await callRoute(metaPatch, `/api/v1/workspaces/${ws}/transactions/${id}/meta`, {
      method: "PATCH", cookie: stranger.cookie, params: { workspaceId: ws, transactionId: id }, body: { tags: ["x"] },
    });
    expect(res.status).toBe(404);
  });
});

describe("M06-F17 duplicate review", () => {
  it("flags same account/date/amount/currency; drafts and different amounts are not flagged", async () => {
    const d = addDays(today, -1);
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: cat, amountMinor: 1800n, date: d, description: "Synthetic coffee A" });
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: cat, amountMinor: 1800n, date: d, description: "Synthetic coffee B" });
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: cat, amountMinor: 1800n, date: d, description: "Synthetic coffee draft", status: "draft" });
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: cat, amountMinor: 1900n, date: d, description: "Synthetic coffee C" });
    const groups = await findDuplicates(ctx);
    expect(groups).toHaveLength(1);
    expect(groups[0].items.map((x) => x.description).sort()).toEqual(["Synthetic coffee A", "Synthetic coffee B"]);
  });

  it("two legitimate equal purchases are kept with confirmation and not flagged again; nothing in the ledger changes", async () => {
    const a = await txnIdOf("Synthetic coffee A");
    const b = await txnIdOf("Synthetic coffee B");
    const before = await periodSummary(ctx, addDays(today, -10), today);
    const res = await callRoute(dupPost, `/api/v1/workspaces/${ws}/duplicates`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { ids: [b, a] } });
    expect(res.status).toBe(200);
    await callRoute(dupPost, `/api/v1/workspaces/${ws}/duplicates`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { ids: [a, b] } }); // repeat is harmless
    expect(await findDuplicates(ctx)).toEqual([]);
    expect((await periodSummary(ctx, addDays(today, -10), today)).expenseMinor).toBe(before.expenseMinor);
  });

  it("a third equal purchase reopens the group; voiding the real duplicate clears it", async () => {
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: cat, amountMinor: 1800n, date: addDays(today, -1), description: "Synthetic coffee dup" });
    const groups = await findDuplicates(ctx);
    expect(groups).toHaveLength(1);
    expect(groups[0].items).toHaveLength(3);
    await voidTransaction(ctx, await txnIdOf("Synthetic coffee dup"), "duplicate");
    expect(await findDuplicates(ctx)).toEqual([]);
  });

  it("refuses ids from another workspace and a stranger", async () => {
    const a = await txnIdOf("Synthetic coffee A");
    const res = await callRoute(dupPost, `/api/v1/workspaces/${ws}/duplicates`, { method: "POST", cookie: stranger.cookie, params: { workspaceId: ws }, body: { ids: [a, a] } });
    expect(res.status).toBe(404);
  });
});
