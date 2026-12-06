import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUT as prefsPut } from "@/app/api/v1/me/notifications/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, notificationLog, notificationPrefs } from "@/server/db/schema";
import { addDays, todayIn } from "@/lib/capture/parse";
import { createBudget } from "@/server/services/budgets";
import { runNotifications, saveNotificationPrefs } from "@/server/services/notifications";
import { detectFromRows, detectRecurring } from "@/server/services/recurring";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { postSyntheticExpense } from "../helpers/synthetic-ledger";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let strangerWs: string;
let ctx: WorkspaceContext;
let food: string;
let subs: string;

afterAll(async () => {
  const db = getDb();
  await db.delete(notificationLog).where(eq(notificationLog.userId, owner.id));
  await db.delete(notificationPrefs);
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("alerts-owner");
  stranger = await createVerifiedUser("alerts-stranger");
  const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Alerts owner" }, settings)).id;
  strangerWs = (await createPersonalWorkspace({ userId: stranger.id, displayName: "Stranger" }, settings)).id;
  const db = getDb();
  food = (await db.insert(categories).values({ tenantId: ws, nameAr: "مطاعم تجريبية", nameEn: "Synthetic dining", kind: "expense" }).returning({ id: categories.id }))[0].id;
  subs = (await db.insert(categories).values({ tenantId: ws, nameAr: "اشتراكات تجريبية", nameEn: "Synthetic subscriptions", kind: "expense" }).returning({ id: categories.id }))[0].id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
});

/** 10:00 Dubai on a given date (06:00Z). */
const dubaiAt = (date: string, hour: number) => new Date(`${date}T${String(hour - 4).padStart(2, "0")}:00:00Z`);

describe("M11-F15 budget threshold alerts", () => {
  const today = todayIn("Asia/Dubai");
  const month = today.slice(0, 7);
  const mine = async () => (await getDb().select().from(notificationLog).where(eq(notificationLog.userId, owner.id))).filter((r) => r.kind === "budget_alert");

  it("rejects alerts without a workspace and refuses someone else's workspace", async () => {
    const put = (body: unknown) => callRoute(prefsPut, "/api/v1/me/notifications", { method: "PUT", cookie: owner.cookie, body });
    expect((await put({ tenantId: null, budgetAlerts: true, summaryFrequency: "off", channel: "push" })).status).toBe(400);
    expect((await put({ tenantId: strangerWs, budgetAlerts: true, summaryFrequency: "off", channel: "push" })).status).toBe(404);
    const ok = await put({ tenantId: ws, budgetAlerts: true, summaryFrequency: "off", channel: "push" });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ tenantId: ws, budgetAlerts: true, channel: "push" });
  });

  it("sends nothing under 80%, one 80% alert, then one 100% alert, never twice", async () => {
    await createBudget(ctx, { categoryId: food, month, amount: "1000" });
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: food, amountMinor: 50000n, date: `${month}-01` });
    await runNotifications();
    expect(await mine()).toHaveLength(0);

    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: food, amountMinor: 35000n, date: `${month}-01` });
    await runNotifications();
    await runNotifications(); // repeated tick
    let rows = await mine();
    expect(rows).toHaveLength(1);
    expect(rows[0].dedupeKey).toMatch(new RegExp(`:${month}:80$`));
    // No device registered and no keys in tests: recorded honestly as failed, not "sent".
    expect(rows[0]).toMatchObject({ channel: "push", status: "failed" });

    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: food, amountMinor: 20000n, date: `${month}-01` });
    await runNotifications();
    await runNotifications();
    rows = await mine();
    expect(rows.map((r) => r.dedupeKey.split(":").at(-1)).sort()).toEqual(["100", "80"]);
  });

  it("WhatsApp channel without a linked number is logged, not sent", async () => {
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "daily", channel: "whatsapp" });
    const out = await runNotifications(dubaiAt(addDays(today, 1), 10));
    const r = out.find((x) => x.kind === "summary" && x.dedupeKey.includes(owner.id));
    expect(r).toMatchObject({ status: "failed", detail: "no_linked_number" });
  });
});

describe("M11-F17 scheduled summaries", () => {
  const day = "2027-03-01"; // a Monday and the 1st
  const mine = async () => getDb().select().from(notificationLog).where(like(notificationLog.dedupeKey, `summary:${owner.id}:%`));

  it("is not sent before 09:00, then once per period whatever the number of ticks", async () => {
    await getDb().delete(notificationLog).where(like(notificationLog.dedupeKey, `summary:${owner.id}:%`));
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "weekly", channel: "push" });
    await runNotifications(dubaiAt(day, 8));
    expect(await mine()).toHaveLength(0);
    await runNotifications(dubaiAt(day, 10));
    await runNotifications(dubaiAt(day, 11));
    const rows = await mine();
    expect(rows).toHaveLength(1);
    expect(rows[0].dedupeKey).toBe(`summary:${owner.id}:${ws}:weekly:2027-02-22`);
    // Tuesday: weekly summary is not due.
    await runNotifications(dubaiAt("2027-03-02", 10));
    expect(await mine()).toHaveLength(1);
  });

  it("off means nothing is sent", async () => {
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "off", channel: "push" });
    await runNotifications(dubaiAt("2027-03-08", 10));
    expect(await mine()).toHaveLength(1);
  });
});

describe("M10-F11 recurring payment detection", () => {
  const row = (id: string, date: string, amountMinor: bigint, description = "Synthetic Streaming", financialAccountId: string | null = "acc-1") => ({
    id, kind: "expense" as const, status: "posted" as const, date, description, amountMinor, currency: "AED", categoryIds: ["cat-1"], financialAccountId,
  });

  it("3 similar monthly payments → one monthly candidate with the next expected date", () => {
    const out = detectFromRows([row("a", "2026-09-05", 3999n), row("b", "2026-10-05", 3999n), row("c", "2026-11-04", 4100n)]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ description: "Synthetic Streaming", frequency: "monthly", occurrences: 3, amount: "39.99", lastDate: "2026-11-04", categoryId: "cat-1" });
    expect(out[0].nextDate).toBe("2026-12-04");
  });

  it("ignores 2 payments, irregular gaps, other descriptions and names already saved as commitments", () => {
    expect(detectFromRows([row("a", "2026-10-05", 3999n), row("b", "2026-11-05", 3999n)])).toHaveLength(0);
    expect(detectFromRows([row("a", "2026-08-01", 3999n), row("b", "2026-08-20", 3999n), row("c", "2026-11-05", 3999n)])).toHaveLength(0);
    expect(detectFromRows([row("a", "2026-09-05", 3999n), row("b", "2026-10-05", 3999n, "Other shop"), row("c", "2026-11-05", 3999n)])).toHaveLength(0);
    expect(detectFromRows([row("a", "2026-09-05", 3999n), row("b", "2026-10-05", 3999n), row("c", "2026-11-05", 3999n)], ["synthetic streaming"])).toHaveLength(0);
  });

  it("detects from posted ledger data of the workspace only, and drafts do not count", async () => {
    const today = todayIn("Asia/Dubai");
    for (const d of [90, 60, 30]) {
      await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: subs, amountMinor: 2500n, date: addDays(today, -d), description: "Synthetic Gym" });
    }
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: subs, amountMinor: 900n, date: addDays(today, -90), description: "Synthetic Cloud", status: "draft" });
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: subs, amountMinor: 900n, date: addDays(today, -60), description: "Synthetic Cloud" });
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: subs, amountMinor: 900n, date: addDays(today, -30), description: "Synthetic Cloud" });
    const found = await detectRecurring(ctx);
    expect(found.map((c) => c.description)).toEqual(["Synthetic Gym"]);
    expect(found[0]).toMatchObject({ frequency: "monthly", amount: "25.00", categoryId: subs });
    const strangerCtx = (await resolveWorkspaceAccess(stranger.id, strangerWs))!;
    expect(await detectRecurring(strangerCtx)).toEqual([]);
  });
});
