import { and, eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { POST as bulkPost } from "@/app/api/v1/workspaces/[workspaceId]/transactions/bulk/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { auditEvents, categories, transactions, whatsappOutboundMessages } from "@/server/db/schema";
import { resetEnvCache } from "@/server/env";
import { createAccount, periodSummary } from "@/server/services/ledger";
import { getTransactionDetail, searchTransactions } from "@/server/services/ledger-ops";
import { saveDrafts, postDraft } from "@/server/services/capture";
import { sendWhatsApp } from "@/server/services/whatsapp";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

const PHONE = "+971500000301"; // synthetic
const ENV = { WHATSAPP_MODE: "live", WHATSAPP_APP_SECRET: "x".repeat(32), WHATSAPP_VERIFY_TOKEN: "y".repeat(32), WHATSAPP_SEND_ENABLED: "true", WHATSAPP_ACCESS_TOKEN: "t".repeat(40), WHATSAPP_PHONE_NUMBER_ID: "1234567890", CHANNEL_TEST_ALLOWLIST: PHONE };

afterEach(() => {
  for (const k of Object.keys(ENV)) delete process.env[k];
  resetEnvCache();
});
afterAll(async () => {
  await getDb().delete(whatsappOutboundMessages).where(like(whatsappOutboundMessages.dedupeKey, "retry-test:%"));
  await closeDb();
});

describe("M11-F19 send retries", () => {
  let n = 0;
  const key = () => `retry-test:${Date.now()}:${n++}`;
  const run = async (responses: (() => Response | Promise<Response>)[]) => {
    Object.assign(process.env, ENV);
    resetEnvCache();
    let calls = 0;
    const waits: number[] = [];
    const fetchImpl = (async () => {
      const r = responses[Math.min(calls, responses.length - 1)];
      calls++;
      return r();
    }) as unknown as typeof fetch;
    const k = key();
    const out = await sendWhatsApp(null, PHONE, "assistant_reply", "hello", k, { fetchImpl, sleep: async (ms) => void waits.push(ms) });
    const [row] = await getDb().select().from(whatsappOutboundMessages).where(eq(whatsappOutboundMessages.dedupeKey, k));
    return { out, calls, waits, row };
  };
  const ok = () => new Response(JSON.stringify({ messages: [{ id: "wamid.ok" }] }), { status: 200 });
  const err = (status: number, code?: number) => () => new Response(JSON.stringify({ error: { code } }), { status });

  it("a transient failure (5xx) is retried with backoff and then succeeds", async () => {
    const r = await run([err(503), ok]);
    expect(r.out).toMatchObject({ status: "sent" });
    expect(r.calls).toBe(2);
    expect(r.waits).toEqual([500]);
    expect(r.row).toMatchObject({ status: "sent", attempts: 2, errorCode: null });
  });

  it("rate limit and network errors retry up to 3 attempts, then stop and stay visible as failed", async () => {
    const r = await run([err(429, 130429), () => Promise.reject(new Error("net")), err(429, 130429)]);
    expect(r.calls).toBe(3);
    expect(r.waits).toEqual([500, 2000]);
    expect(r.row).toMatchObject({ status: "failed", attempts: 3, errorCode: "http_429_130429" });
  });

  it("a permanent failure (400 bad number / template) stops at once", async () => {
    const r = await run([err(400, 131026), ok]);
    expect(r.calls).toBe(1);
    expect(r.waits).toEqual([]);
    expect(r.row).toMatchObject({ status: "failed", attempts: 1, errorCode: "http_400_131026" });
  });

  it("simulation mode makes no provider call", async () => {
    let called = false;
    const k = key();
    await sendWhatsApp(null, PHONE, "assistant_reply", "hello", k, { fetchImpl: (async () => { called = true; return ok(); }) as unknown as typeof fetch });
    expect(called).toBe(false);
  });
});

describe("M06-F16 bulk classification", () => {
  let owner: TestUser;
  let ws: string;
  let ctx: WorkspaceContext;
  let food: string;
  let travel: string;
  let incomeCat: string;
  const ids: string[] = [];
  let other: string;

  beforeAll(async () => {
    owner = await createVerifiedUser("bulk-owner");
    ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Bulk owner" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
    ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
    const ins = async (nameAr: string, nameEn: string, kind: "expense" | "income" = "expense") => (await getDb().insert(categories).values({ tenantId: ws, nameAr, nameEn, kind }).returning({ id: categories.id }))[0].id;
    food = await ins("مطاعم جماعي", "Bulk food");
    travel = await ins("سفر جماعي", "Bulk travel");
    incomeCat = await ins("دخل جماعي", "Bulk income", "income");
    const acc = await createAccount(ctx, { name: "كاش جماعي", kind: "cash_wallet", currency: "AED", openingBalance: "1000" });
    const today = todayIn("Asia/Dubai");
    for (const [i, amount] of ["40", "60", "25"].entries()) {
      const [draft] = await saveDrafts(ctx, "manual", [{ kind: "expense", amount, currency: "AED", date: addDays(today, -1), categoryId: food, financialAccountId: acc.id, description: `bulk ${i}` }], `bulk-${i}-${Date.now()}`);
      const posted = await postDraft(ctx, draft.id);
      if (i < 2) ids.push(posted.transactionId!);
      else other = posted.transactionId!;
    }
  });

  it("re-categorizes and tags only the selected rows; totals move from food to travel; one batch audit event", async () => {
    const from = addDays(todayIn("Asia/Dubai"), -5);
    const to = todayIn("Asia/Dubai");
    const before = await periodSummary(ctx, from, to);
    const res = await callRoute(bulkPost, `/api/v1/workspaces/${ws}/transactions/bulk`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { ids, addTags: ["رحلة"], categoryId: travel } });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ updated: 2, skipped: 0 });
    for (const id of ids) expect((await getTransactionDetail(ctx, id)).categoryId).toBe(travel);
    expect((await getTransactionDetail(ctx, other)).categoryId).toBe(food);
    expect((await searchTransactions(ctx, { tag: "رحلة" })).items.map((x) => x.id).sort()).toEqual([...ids].sort());
    const after = await periodSummary(ctx, from, to);
    expect(after.expenseMinor).toBe(before.expenseMinor);
    const cat = (s: typeof after, id: string) => s.expenseByCategory.find((c) => c.categoryId === id)?.totalMinor ?? 0n;
    expect(cat(after, travel)).toBe(10000n);
    expect(cat(after, food)).toBe(2500n);
    const batch = await getDb().select().from(auditEvents).where(and(eq(auditEvents.tenantId, ws), eq(auditEvents.action, "transaction.bulk_updated")));
    expect(batch).toHaveLength(1);
  });

  it("an income category on expenses is skipped, not forced; removing a tag works", async () => {
    const res = await callRoute(bulkPost, `/api/v1/workspaces/${ws}/transactions/bulk`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { ids, removeTags: ["رحلة"], categoryId: incomeCat } });
    expect(res.body.data.outcomes.every((o: { result: string }) => o.result === "updated")).toBe(true); // tags removed
    expect(res.body.data.outcomes.every((o: { reason?: string }) => o.reason === "category_kind")).toBe(true);
    for (const id of ids) expect((await getTransactionDetail(ctx, id)).categoryId).toBe(travel);
    expect((await searchTransactions(ctx, { tag: "رحلة" })).total).toBe(0);
  });

  it("refuses ids outside the workspace and an empty change", async () => {
    const stranger = await createVerifiedUser("bulk-stranger");
    const sws = (await createPersonalWorkspace({ userId: stranger.id, displayName: "S" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
    const res = await callRoute(bulkPost, `/api/v1/workspaces/${sws}/transactions/bulk`, { method: "POST", cookie: stranger.cookie, params: { workspaceId: sws }, body: { ids, addTags: ["x"] } });
    expect(res.status).toBe(404);
    expect((await callRoute(bulkPost, `/api/v1/workspaces/${ws}/transactions/bulk`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { ids } })).status).toBe(400);
    expect((await getDb().select().from(transactions).where(eq(transactions.tenantId, ws))).length).toBeGreaterThan(0);
  });
});
