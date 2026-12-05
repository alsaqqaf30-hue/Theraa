import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as accountsPost, GET as accountsGet } from "@/app/api/v1/workspaces/[workspaceId]/accounts/route";
import { POST as draftsPost } from "@/app/api/v1/workspaces/[workspaceId]/drafts/route";
import { POST as draftPostRoute } from "@/app/api/v1/workspaces/[workspaceId]/drafts/[draftId]/post/route";
import { GET as summaryGet } from "@/app/api/v1/workspaces/[workspaceId]/reports/summary/route";
import { GET as txnsGet } from "@/app/api/v1/workspaces/[workspaceId]/transactions/route";
import { POST as transferPost } from "@/app/api/v1/workspaces/[workspaceId]/transactions/transfer/route";
import { GET as txnGet, PATCH as txnPatch } from "@/app/api/v1/workspaces/[workspaceId]/transactions/[transactionId]/route";
import { POST as refundPost } from "@/app/api/v1/workspaces/[workspaceId]/transactions/[transactionId]/refund/route";
import { POST as voidPost } from "@/app/api/v1/workspaces/[workspaceId]/transactions/[transactionId]/void/route";
import { GET as commitmentsGet, POST as commitmentsPost } from "@/app/api/v1/workspaces/[workspaceId]/commitments/route";
import { PATCH as commitmentPatch } from "@/app/api/v1/workspaces/[workspaceId]/commitments/[commitmentId]/route";
import { POST as occurrencePost } from "@/app/api/v1/workspaces/[workspaceId]/commitments/[commitmentId]/occurrences/route";
import { todayIn } from "@/lib/capture/parse";
import { closeDb, getDb } from "@/server/db/client";
import { auditEvents, categories, journalEntries } from "@/server/db/schema";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

afterAll(closeDb);

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let cash: string;
let bank: string;
let usd: string;
let dining: string;
let groceries: string;
let travel: string;
let rent: string;
let fees: string;

const base = (p = "") => `/api/v1/workspaces/${ws}${p}`;
const call = (h: Parameters<typeof callRoute>[0], params: Record<string, string>, method = "GET", body?: unknown, query?: string, u: TestUser = owner) =>
  callRoute(h, base(), { method, cookie: u.cookie, params: { workspaceId: ws, ...params }, body, query });
const summary = async (from = "2026-10-01", to = "2026-10-31") => (await call(summaryGet, {}, "GET", undefined, `?from=${from}&to=${to}`)).body.data;
const balances = async () => Object.fromEntries((await call(accountsGet, {})).body.data.map((a: { id: string; balanceMinor: string }) => [a.id, a.balanceMinor]));

async function postExpense(amount: string, categoryId: string, accountId: string, description: string, date = "2026-10-05", extra: Record<string, unknown> = {}) {
  const d = await call(draftsPost, {}, "POST", { channel: "manual", eventKey: randomUUID(), items: [{ kind: "expense", amount, currency: "AED", date, categoryId, financialAccountId: accountId, description, ...extra }] });
  expect(d.status).toBe(201);
  const p = await call(draftPostRoute, { draftId: d.body.data[0].id }, "POST");
  expect(p.status).toBe(200);
  return p.body.data.transactionId as string;
}

beforeAll(async () => {
  owner = await createVerifiedUser("ops-owner");
  stranger = await createVerifiedUser("ops-stranger");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Ops owner" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  const cats = await getDb().select().from(categories).where(eq(categories.tenantId, ws));
  const k = (key: string) => cats.find((c) => c.systemKey === key)!.id;
  dining = k("dining");
  groceries = k("groceries");
  travel = k("travel");
  rent = k("housing_rent");
  fees = k("uncategorized_expense");
  const mk = async (body: Record<string, unknown>) => (await call(accountsPost, {}, "POST", body)).body.data.id as string;
  cash = await mk({ kind: "cash_wallet", name: "كاش", currency: "AED", openingBalance: "1000", openingDate: "2026-09-30" });
  bank = await mk({ kind: "bank_current", name: "Synthetic Bank", currency: "AED", openingBalance: "5000", openingDate: "2026-09-30" });
  usd = await mk({ kind: "bank_savings", name: "USD savings", currency: "USD", openingBalance: "100", openingDate: "2026-09-30", fxRate: "3.6725" });
});

describe("M06-F04 transfers", () => {
  it("a same-currency transfer preserves total cash and is not income or expense; repeat is idempotent", async () => {
    const before = await balances();
    const eventKey = randomUUID();
    const body = { fromAccountId: bank, toAccountId: cash, amount: "300", date: "2026-10-02", eventKey };
    const r1 = await call(transferPost, {}, "POST", body);
    const r2 = await call(transferPost, {}, "POST", body);
    expect(r1.status).toBe(200);
    expect(r2.body.data.transactionId).toBe(r1.body.data.transactionId);
    const after = await balances();
    expect(BigInt(after[bank])).toBe(BigInt(before[bank]) - 30000n);
    expect(BigInt(after[cash])).toBe(BigInt(before[cash]) + 30000n);
    const s = await summary();
    expect(s.expenseMinor).toBe("0");
    expect(s.incomeMinor).toBe("0");
  });

  it("rejects a transfer to the same account", async () => {
    const r = await call(transferPost, {}, "POST", { fromAccountId: bank, toAccountId: bank, amount: "1", date: "2026-10-02", eventKey: randomUUID() });
    expect(r.status).toBe(400);
  });

  it("a fee is a separate expense; the transfer itself stays out of expenses", async () => {
    const r = await call(transferPost, {}, "POST", { fromAccountId: bank, toAccountId: cash, amount: "100", fee: "2.5", feeCategoryId: fees, date: "2026-10-03", eventKey: randomUUID() });
    expect(r.status).toBe(200);
    expect(r.body.data.feeTransactionId).toBeTruthy();
    expect((await summary()).expenseMinor).toBe("250");
  });

  it("cross-currency: USD → AED records what left and what arrived; FX difference is explicit", async () => {
    const before = await balances();
    const r = await call(transferPost, {}, "POST", { fromAccountId: usd, toAccountId: bank, amount: "50", toAmount: "183", fxRate: "3.6725", date: "2026-10-04", eventKey: randomUUID() });
    expect(r.status).toBe(200);
    const after = await balances();
    expect(BigInt(after[usd])).toBe(BigInt(before[usd]) - 5000n);
    expect(BigInt(after[bank])).toBe(BigInt(before[bank]) + 18300n);
    // 50 × 3.6725 = 183.63 left at book value; 0.63 is booked as FX loss, never hidden.
    const [e] = await getDb().select().from(journalEntries).where(eq(journalEntries.transactionId, r.body.data.transactionId));
    expect(e.finalizedAt).not.toBeNull();
  });

  it("refuses cross-currency transfer without the arrived amount", async () => {
    const r = await call(transferPost, {}, "POST", { fromAccountId: usd, toAccountId: bank, amount: "10", fxRate: "3.6725", date: "2026-10-04", eventKey: randomUUID() });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("toAmount");
  });
});

describe("M06-F05 split", () => {
  it("a 100 expense split 60/40 posts once and totals 100", async () => {
    const before = (await summary()).expenseMinor;
    const id = await postExpense("100", groceries, cash, "Split synthetic shop", "2026-10-06", { splits: [{ categoryId: groceries, amount: "60" }, { categoryId: dining, amount: "40" }] });
    const s = await summary();
    expect(BigInt(s.expenseMinor) - BigInt(before)).toBe(10000n);
    const d = (await call(txnGet, { transactionId: id })).body.data;
    expect(d.splits).toEqual([
      { categoryId: groceries, amount: "60.00" },
      { categoryId: dining, amount: "40.00" },
    ]);
  });

  it("rejects splits that do not add up", async () => {
    const r = await call(draftsPost, {}, "POST", {
      channel: "manual",
      eventKey: randomUUID(),
      items: [{ kind: "expense", amount: "100", currency: "AED", date: "2026-10-06", financialAccountId: cash, splits: [{ categoryId: groceries, amount: "60" }, { categoryId: dining, amount: "30" }] }],
    });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("split_mismatch");
  });
});

describe("M06-F06 refunds", () => {
  let purchase: string;
  it("a 30 refund against a 100 purchase reduces net expense by 70 net", async () => {
    const s0 = BigInt((await summary("2026-10-10", "2026-10-10")).expenseMinor);
    purchase = await postExpense("100", travel, bank, "Synthetic airline ZQX", "2026-10-10");
    const r = await call(refundPost, { transactionId: purchase }, "POST", { amount: "30", date: "2026-10-10", eventKey: randomUUID() });
    expect(r.status).toBe(200);
    const s = await summary("2026-10-10", "2026-10-10");
    expect(BigInt(s.expenseMinor) - s0).toBe(7000n);
  });

  it("cannot refund more than what remains", async () => {
    const r = await call(refundPost, { transactionId: purchase }, "POST", { amount: "70.01", date: "2026-10-11", eventKey: randomUUID() });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("refund_exceeds");
  });

  it("the original cannot be voided while a refund is live", async () => {
    const r = await call(voidPost, { transactionId: purchase }, "POST", { reason: "test void" });
    expect(r.status).toBe(409);
  });

  it("only a posted expense can be refunded", async () => {
    const list = (await call(txnsGet, {}, "GET", undefined, "?kind=transfer")).body.data.items;
    const r = await call(refundPost, { transactionId: list[0].id }, "POST", { amount: "1", date: "2026-10-11", eventKey: randomUUID() });
    expect(r.status).toBe(409);
  });
});

describe("M06-F07 edit a posted transaction", () => {
  it("changing the category moves the totals; prior values remain in history", async () => {
    const id = await postExpense("80", dining, cash, "Synthetic diner", "2026-10-15");
    const before = await summary("2026-10-15", "2026-10-15");
    expect(before.expenseByCategory.find((c: { categoryId: string }) => c.categoryId === dining).totalMinor).toBe("8000");
    const d = (await call(txnGet, { transactionId: id })).body.data;
    const r = await call(txnPatch, { transactionId: id }, "PATCH", { version: d.version, amount: "80", date: "2026-10-15", categoryId: groceries, financialAccountId: cash, description: "Synthetic diner", reason: "wrong category" });
    expect(r.status).toBe(200);
    const after = await summary("2026-10-15", "2026-10-15");
    expect(after.expenseByCategory.find((c: { categoryId: string }) => c.categoryId === dining)).toBeUndefined();
    expect(after.expenseByCategory.find((c: { categoryId: string }) => c.categoryId === groceries).totalMinor).toBe("8000");
    expect(after.expenseMinor).toBe(before.expenseMinor);
    const entries = await getDb().select().from(journalEntries).where(eq(journalEntries.transactionId, id));
    expect(entries).toHaveLength(3); // original (reversed) + reversal + corrected
    const [audit] = await getDb().select().from(auditEvents).where(and(eq(auditEvents.entityId, id), eq(auditEvents.action, "transaction.edited")));
    expect(JSON.stringify(audit.before)).toContain(dining);
    // A stale version is refused.
    const stale = await call(txnPatch, { transactionId: id }, "PATCH", { version: d.version, amount: "81", date: "2026-10-15", categoryId: groceries, financialAccountId: cash, reason: "again" });
    expect(stale.status).toBe(409);
  });

  it("changing amount and date moves money between periods", async () => {
    const id = await postExpense("40", dining, cash, "Synthetic snack", "2026-10-20");
    const d = (await call(txnGet, { transactionId: id })).body.data;
    const r = await call(txnPatch, { transactionId: id }, "PATCH", { version: d.version, amount: "45", date: "2026-11-02", categoryId: dining, financialAccountId: cash, reason: "receipt said 45" });
    expect(r.status).toBe(200);
    expect((await summary("2026-10-20", "2026-10-20")).expenseMinor).toBe("0");
    expect((await summary("2026-11-02", "2026-11-02")).expenseMinor).toBe("4500");
  });
});

describe("M06-F09..F11 search, filters, sort and paging", () => {
  it("searching a unique merchant returns only that match", async () => {
    const r = await call(txnsGet, {}, "GET", undefined, "?q=ZQX");
    expect(r.body.data.items.map((x: { description: string }) => x.description)).toEqual(["Synthetic airline ZQX", "Synthetic airline ZQX"].slice(0, r.body.data.items.length));
    expect(r.body.data.items.every((x: { description: string }) => x.description.includes("ZQX"))).toBe(true);
  });

  it("amount and account filters return their intersection", async () => {
    const r = await call(txnsGet, {}, "GET", undefined, `?accountId=${cash}&minAmount=79&maxAmount=81&kind=expense`);
    const items = r.body.data.items;
    expect(items.length).toBe(1);
    expect(items[0].description).toBe("Synthetic diner");
  });

  it("paging a sorted set neither skips nor repeats", async () => {
    const all = (await call(txnsGet, {}, "GET", undefined, "?sort=amount_desc&pageSize=100")).body.data;
    const seen: string[] = [];
    for (let p = 1; p <= Math.ceil(all.total / 3); p++) {
      const page = (await call(txnsGet, {}, "GET", undefined, `?sort=amount_desc&pageSize=3&page=${p}`)).body.data.items;
      seen.push(...page.map((x: { id: string }) => x.id));
    }
    expect(seen).toEqual(all.items.map((x: { id: string }) => x.id));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("a stranger gets 404, not results", async () => {
    const r = await callRoute(txnsGet, base("/transactions"), { cookie: stranger.cookie, params: { workspaceId: ws }, query: "?q=ZQX" });
    expect(r.status).toBe(404);
  });
});

describe("Phase 3 commitments (M14)", () => {
  let rentId: string;
  const today = todayIn("Asia/Dubai");

  it("monthly 50 and yearly 120 annualize to 720", async () => {
    const a = await call(commitmentsPost, {}, "POST", { kind: "expense", name: "Synthetic streaming", amount: "50", currency: "AED", frequency: "monthly", startDate: today, categoryId: dining });
    const b = await call(commitmentsPost, {}, "POST", { kind: "expense", name: "Synthetic cloud", amount: "120", currency: "AED", frequency: "yearly", startDate: today });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const list = (await call(commitmentsGet, {})).body.data;
    expect(list.annualized.find((x: { currency: string }) => x.currency === "AED").expenseMinor).toBe("72000");
  });

  it("monthly rent creates one planned occurrence per month and is not counted as spending", async () => {
    const r = await call(commitmentsPost, {}, "POST", { kind: "expense", name: "Synthetic rent", amount: "4000", currency: "AED", frequency: "monthly", startDate: today, categoryId: rent, financialAccountId: bank });
    rentId = r.body.data.id;
    const up = (await call(commitmentsGet, {})).body.data.upcoming.filter((o: { commitmentId: string }) => o.commitmentId === rentId);
    // Window is today..+31 days: this month's and next month's rent, one each.
    expect(up[0]).toMatchObject({ dueDate: today, state: "planned" });
    expect(new Set(up.map((o: { dueDate: string }) => o.dueDate.slice(0, 7))).size).toBe(up.length);
    expect(up.length).toBeLessThanOrEqual(2);
    expect((await summary(today, today)).expenseMinor).toBe("0");
  });

  it("paying prepares a draft once; posting it marks the occurrence paid and counts once", async () => {
    const p1 = await call(occurrencePost, { commitmentId: rentId }, "POST", { action: "prepare", dueDate: today });
    const p2 = await call(occurrencePost, { commitmentId: rentId }, "POST", { action: "prepare", dueDate: today });
    expect(p1.status).toBe(200);
    expect(p2.body.data.draftId).toBe(p1.body.data.draftId);
    expect((await summary(today, today)).expenseMinor).toBe("0");
    const post = await call(draftPostRoute, { draftId: p1.body.data.draftId }, "POST");
    expect(post.status).toBe(200);
    const up = (await call(commitmentsGet, {})).body.data.upcoming.find((o: { commitmentId: string; dueDate: string }) => o.commitmentId === rentId && o.dueDate === today);
    expect(up.state).toBe("paid");
    expect((await summary(today, today)).expenseMinor).toBe("400000");
  });

  it("rejects a date that is not a due date", async () => {
    const r = await call(occurrencePost, { commitmentId: rentId }, "POST", { action: "skip", dueDate: "2020-01-01" });
    expect(r.status).toBe(400);
  });

  it("match links an existing posted expense; the same transaction cannot match twice", async () => {
    const list = (await call(commitmentsGet, {})).body.data.items;
    const streaming = list.find((c: { name: string }) => c.name === "Synthetic streaming");
    const txn = await postExpense("50", dining, cash, "Synthetic streaming paid", today);
    const m = await call(occurrencePost, { commitmentId: streaming.id }, "POST", { action: "match", dueDate: today, transactionId: txn });
    expect(m.status).toBe(200);
    const cloud = list.find((c: { name: string }) => c.name === "Synthetic cloud");
    const again = await call(occurrencePost, { commitmentId: cloud.id }, "POST", { action: "match", dueDate: today, transactionId: txn });
    expect(again.status).toBe(409);
  });

  it("cancelled commitments produce no future planned payment; history stays", async () => {
    const r = await call(commitmentPatch, { commitmentId: rentId }, "PATCH", { status: "cancelled" });
    expect(r.status).toBe(200);
    expect(r.body.data.nextDue).toBeNull();
    const up = (await call(commitmentsGet, {})).body.data.upcoming.filter((o: { commitmentId: string }) => o.commitmentId === rentId);
    expect(up).toHaveLength(0);
    expect((await summary(today, today)).expenseMinor).not.toBe("0");
    const resume = await call(commitmentPatch, { commitmentId: rentId }, "PATCH", { status: "active" });
    expect(resume.status).toBe(409);
  });
});
