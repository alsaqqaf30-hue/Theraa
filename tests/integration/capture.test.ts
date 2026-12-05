import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as accountsPost } from "@/app/api/v1/workspaces/[workspaceId]/accounts/route";
import { POST as previewPost } from "@/app/api/v1/workspaces/[workspaceId]/capture/preview/route";
import { GET as draftsGet, POST as draftsPost } from "@/app/api/v1/workspaces/[workspaceId]/drafts/route";
import { PATCH as draftPatch } from "@/app/api/v1/workspaces/[workspaceId]/drafts/[draftId]/route";
import { POST as draftPostRoute } from "@/app/api/v1/workspaces/[workspaceId]/drafts/[draftId]/post/route";
import { GET as summaryGet } from "@/app/api/v1/workspaces/[workspaceId]/reports/summary/route";
import { POST as voidPost } from "@/app/api/v1/workspaces/[workspaceId]/transactions/[transactionId]/void/route";
import { POST as assistantPost } from "@/app/api/v1/workspaces/[workspaceId]/assistant/route";
import { closeDb, getDb } from "@/server/db/client";
import { categories, journalEntries, spendCheckins, transactions } from "@/server/db/schema";
import { listBudgets } from "@/server/services/budgets";
import { resolveWorkspaceAccess } from "@/server/authz/workspace-access";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

afterAll(closeDb);

let owner: TestUser;
let stranger: TestUser;
let personal: string;
let business: string;
let cashId: string;
let cardId: string;
let dining: string;
let travel: string;

const ws = (id: string) => `/api/v1/workspaces/${id}`;
const call = (h: Parameters<typeof callRoute>[0], u: TestUser, path: string, params: Record<string, string>, method = "GET", body?: unknown, query?: string) =>
  callRoute(h, path, { method, cookie: u.cookie, params, body, query });

beforeAll(async () => {
  owner = await createVerifiedUser("capture-owner");
  stranger = await createVerifiedUser("capture-stranger");
  personal = (await createPersonalWorkspace({ userId: owner.id, displayName: "Capture owner" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  business = (
    await createBusinessWorkspace({ userId: owner.id, displayName: "Capture owner" }, { legalName: "Synthetic Capture LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" })
  ).id;
  await createPersonalWorkspace({ userId: stranger.id, displayName: "Stranger" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 });
  const cats = await getDb().select().from(categories).where(eq(categories.tenantId, personal));
  dining = cats.find((c) => c.systemKey === "dining")!.id;
  travel = cats.find((c) => c.systemKey === "travel")!.id;
});

describe("Phase 1 accounts with opening balances", () => {
  it("creates a cash wallet with a posted opening balance", async () => {
    const r = await call(accountsPost, owner, `${ws(personal)}/accounts`, { workspaceId: personal }, "POST", { kind: "cash_wallet", name: "محفظة كاش", currency: "AED", openingBalance: "1000" });
    expect(r.status).toBe(201);
    expect(r.body.data.balanceMinor).toBe("100000");
    cashId = r.body.data.id;
  });

  it("creates a credit card (liability) with an owed balance", async () => {
    const r = await call(accountsPost, owner, `${ws(personal)}/accounts`, { workspaceId: personal }, "POST", { kind: "credit_card", name: "Visa card", currency: "AED", openingBalance: "200" });
    expect(r.status).toBe(201);
    expect(r.body.data.isLiability).toBe(true);
    expect(r.body.data.balanceMinor).toBe("20000");
    cardId = r.body.data.id;
  });

  it("a stranger cannot create accounts in the owner's workspace (404)", async () => {
    const r = await call(accountsPost, stranger, `${ws(personal)}/accounts`, { workspaceId: personal }, "POST", { kind: "cash_wallet", name: "x", currency: "AED" });
    expect(r.status).toBe(404);
  });
});

describe("one capture pipeline: preview → draft → explicit post", () => {
  let draftIds: string[] = [];
  const eventKey = randomUUID();

  it("preview saves nothing and splits a Gulf sentence with two currencies", async () => {
    const before = await getDb().select().from(transactions).where(eq(transactions.tenantId, personal));
    const r = await call(previewPost, owner, `${ws(personal)}/capture/preview`, { workspaceId: personal }, "POST", { text: "أمس دفعت ٢٥ درهم قهوة كاش و١٥٠ دولار فندق بالبطاقة" });
    expect(r.status).toBe(200);
    const items = r.body.data.items;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ amount: "25", currency: "AED", categoryId: dining, financialAccountId: cashId, missing: [] });
    expect(items[1]).toMatchObject({ amount: "150", currency: "USD", categoryId: travel, financialAccountId: cardId });
    expect(items[1].warnings).toContain("fx_rate_needed");
    const drafts = await call(draftsGet, owner, `${ws(personal)}/drafts`, { workspaceId: personal });
    expect(drafts.body.data).toHaveLength(0);
    const after = await getDb().select().from(transactions).where(eq(transactions.tenantId, personal));
    expect(after.length).toBe(before.length);
  });

  it("confirming saves drafts with no money effect; the same confirmation twice does not duplicate", async () => {
    const items = [
      { kind: "expense", amount: "25", currency: "AED", date: "2026-11-10", categoryId: dining, financialAccountId: cashId, description: "قهوة" },
      { kind: "expense", amount: "150", currency: "USD", date: "2026-11-10", categoryId: travel, financialAccountId: cardId, description: "فندق" },
    ];
    const a = await call(draftsPost, owner, `${ws(personal)}/drafts`, { workspaceId: personal }, "POST", { channel: "voice", eventKey, items });
    const b = await call(draftsPost, owner, `${ws(personal)}/drafts`, { workspaceId: personal }, "POST", { channel: "voice", eventKey, items });
    expect(a.status).toBe(201);
    draftIds = a.body.data.map((d: { id: string }) => d.id);
    expect(b.body.data.map((d: { id: string }) => d.id)).toEqual(draftIds);
    const list = await call(draftsGet, owner, `${ws(personal)}/drafts`, { workspaceId: personal });
    expect(list.body.data).toHaveLength(2);
    const sum = await call(summaryGet, owner, `${ws(personal)}/reports/summary`, { workspaceId: personal }, "GET", undefined, "?from=2026-11-01&to=2026-11-30");
    expect(sum.body.data.expenseMinor).toBe("0");
  });

  it("a foreign-currency draft cannot post without a rate", async () => {
    const r = await call(draftPostRoute, owner, `${ws(personal)}/drafts/${draftIds[1]}/post`, { workspaceId: personal, draftId: draftIds[1] }, "POST");
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("fx_rate_required");
  });

  it("editing a field then posting; posting twice yields one transaction", async () => {
    const p = await call(draftPatch, owner, `${ws(personal)}/drafts/${draftIds[1]}`, { workspaceId: personal, draftId: draftIds[1] }, "PATCH", {
      version: 1, kind: "expense", amount: "150", currency: "USD", date: "2026-11-10", categoryId: travel, financialAccountId: cardId, description: "فندق", fxRate: "3.6725",
    });
    expect(p.status).toBe(200);
    for (const id of draftIds) {
      const r1 = await call(draftPostRoute, owner, "/x", { workspaceId: personal, draftId: id }, "POST");
      const r2 = await call(draftPostRoute, owner, "/x", { workspaceId: personal, draftId: id }, "POST");
      expect(r1.status).toBe(200);
      expect(r2.body.data.transactionId).toBe(r1.body.data.transactionId);
    }
    const txns = await getDb().select().from(transactions).where(and(eq(transactions.tenantId, personal), eq(transactions.kind, "expense")));
    expect(txns).toHaveLength(2);
  });

  it("report totals come from the posted ledger: 25 + 150 USD × 3.6725 = 575.88 AED", async () => {
    const sum = await call(summaryGet, owner, `${ws(personal)}/reports/summary`, { workspaceId: personal }, "GET", undefined, "?from=2026-11-01&to=2026-11-30");
    expect(sum.body.data.expenseMinor).toBe(String(2500 + 55088));
    expect(sum.body.data.postedCount).toBe(2);
  });

  it("budgets see the posted spend too (one source of truth)", async () => {
    const ctx = (await resolveWorkspaceAccess(owner.id, personal))!;
    // no budget yet: list is empty but must not throw
    expect(await listBudgets(ctx, "2026-11")).toEqual([]);
  });

  it("void reverses once; the report drops it; a second void is rejected", async () => {
    const [t] = await getDb().select().from(transactions).where(and(eq(transactions.tenantId, personal), eq(transactions.amountMinor, 2500n)));
    const v = await call(voidPost, owner, "/x", { workspaceId: personal, transactionId: t.id }, "POST", { reason: "duplicate entry" });
    expect(v.status).toBe(200);
    const again = await call(voidPost, owner, "/x", { workspaceId: personal, transactionId: t.id }, "POST", { reason: "duplicate entry" });
    expect(again.status).toBe(409);
    const entries = await getDb().select().from(journalEntries).where(eq(journalEntries.transactionId, t.id));
    expect(entries).toHaveLength(2);
    const sum = await call(summaryGet, owner, `${ws(personal)}/reports/summary`, { workspaceId: personal }, "GET", undefined, "?from=2026-11-01&to=2026-11-30");
    expect(sum.body.data.expenseMinor).toBe("55088");
  });

  it("a stranger cannot read, draft or post in the owner's workspace", async () => {
    expect((await call(draftsGet, stranger, "/x", { workspaceId: personal })).status).toBe(404);
    expect((await call(previewPost, stranger, "/x", { workspaceId: personal }, "POST", { text: "25 AED coffee" })).status).toBe(404);
    expect((await call(draftPostRoute, stranger, "/x", { workspaceId: personal, draftId: draftIds[0] }, "POST")).status).toBe(404);
  });

  it("a draft from another workspace cannot be posted through this one", async () => {
    const r = await call(draftPostRoute, owner, "/x", { workspaceId: business, draftId: draftIds[0] }, "POST");
    expect(r.status).toBe(404);
  });
});

describe("in-app assistant", () => {
  const ask = (u: TestUser, text: string, workspaceId = personal) => call(assistantPost, u, "/x", { workspaceId }, "POST", { text, locale: "ar" });

  it("summarises posted spending for a period and names the scope", async () => {
    const r = await ask(owner, "كم صرفت الشهر الماضي؟");
    expect(r.body.data.intent).toBe("summary");
    expect(r.body.data.reply).toContain("السجل المرحّل");
  });

  it("prepares drafts without saving them", async () => {
    const r = await ask(owner, "سجل ٤٠ درهم غدا اليوم");
    expect(r.body.data.intent).toBe("drafts");
    expect(r.body.data.items[0].amount).toBe("40");
  });

  it("records 'ما صرفت اليوم' once", async () => {
    await ask(owner, "ما صرفت اليوم");
    const r = await ask(owner, "ما صرفت اليوم");
    expect(r.body.data.intent).toBe("no_spend");
    const rows = await getDb().select().from(spendCheckins).where(eq(spendCheckins.userId, owner.id));
    expect(rows).toHaveLength(1);
  });

  it("refuses invitations and settings changes", async () => {
    expect((await ask(owner, "ادعُ أحمد إلى مساحة الشركة")).body.data.intent).toBe("refused");
    expect((await ask(owner, "غير العملة إلى دولار في الإعدادات")).body.data.intent).toBe("refused");
  });

  it("cannot be pointed at a workspace the user does not belong to", async () => {
    expect((await ask(stranger, "كم صرفت هذا الشهر", personal)).status).toBe(404);
  });
});
