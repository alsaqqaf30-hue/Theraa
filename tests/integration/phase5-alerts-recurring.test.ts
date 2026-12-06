import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUT as prefsPut } from "@/app/api/v1/me/notifications/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, notificationLog, notificationPrefs, recurringDismissals, transactions } from "@/server/db/schema";
import { addDays, todayIn } from "@/lib/capture/parse";
import { createBudget } from "@/server/services/budgets";
import { runNotifications, saveNotificationPrefs } from "@/server/services/notifications";
import { createCommitment, skipOccurrence } from "@/server/services/commitments";
import { detectFromRows, detectRecurring, dismissRecurring, undismissRecurring } from "@/server/services/recurring";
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
  await db.delete(recurringDismissals).where(eq(recurringDismissals.tenantId, ws));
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

describe("configurable threshold and summary time", () => {
  it("first alert at a chosen threshold (60%) instead of 80%", async () => {
    const today = todayIn("Asia/Dubai");
    const month = today.slice(0, 7);
    const cat = (await getDb().insert(categories).values({ tenantId: ws, nameAr: "بقالة تجريبية", nameEn: "Synthetic groceries", kind: "expense" }).returning({ id: categories.id }))[0].id;
    const b = await createBudget(ctx, { categoryId: cat, month, amount: "100" });
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: true, summaryFrequency: "off", channel: "push", budgetThreshold: 60 });
    await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: cat, amountMinor: 6500n, date: `${month}-01` });
    await runNotifications();
    const rows = await getDb().select().from(notificationLog).where(like(notificationLog.dedupeKey, `budget:${owner.id}:${b.id}:%`));
    expect(rows.map((r) => r.dedupeKey.split(":").at(-1))).toEqual(["60"]);
  });

  it("summary at a chosen hour (07:00) is sent at 07:00, not at 06:00", async () => {
    const day = "2027-04-05"; // Monday
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "weekly", channel: "push", summaryHour: 7 });
    await runNotifications(dubaiAt(day, 6));
    const key = `summary:${owner.id}:${ws}:weekly:2027-03-29`;
    expect(await getDb().select().from(notificationLog).where(eq(notificationLog.dedupeKey, key))).toHaveLength(0);
    await runNotifications(dubaiAt(day, 7));
    expect(await getDb().select().from(notificationLog).where(eq(notificationLog.dedupeKey, key))).toHaveLength(1);
  });

  it("rejects out-of-range settings", async () => {
    const put = (body: unknown) => callRoute(prefsPut, "/api/v1/me/notifications", { method: "PUT", cookie: owner.cookie, body });
    const base = { tenantId: ws, budgetAlerts: true, summaryFrequency: "off", channel: "push" };
    expect((await put({ ...base, budgetThreshold: 30 })).status).toBe(400);
    expect((await put({ ...base, summaryHour: 3 })).status).toBe(400);
    expect((await put({ ...base, billDaysBefore: 30 })).status).toBe(400);
  });
});

describe("M11-F16 payment reminders for commitments", () => {
  it("reminds once before a planned bill; a skipped bill and income are never reminded", async () => {
    const today = todayIn("Asia/Dubai");
    const tomorrow = addDays(today, 1);
    const rent = await createCommitment(ctx, { kind: "expense", name: "إيجار تجريبي", amount: "2000", currency: "AED", frequency: "monthly", startDate: tomorrow });
    const gym = await createCommitment(ctx, { kind: "expense", name: "نادي تجريبي", amount: "150", currency: "AED", frequency: "monthly", startDate: tomorrow });
    const salary = await createCommitment(ctx, { kind: "income", name: "راتب تجريبي", amount: "9000", currency: "AED", frequency: "monthly", startDate: tomorrow });
    await skipOccurrence(ctx, gym.id, tomorrow);
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "off", channel: "push", billReminders: true, billDaysBefore: 1 });
    await runNotifications();
    await runNotifications();
    const mine = await getDb().select().from(notificationLog).where(like(notificationLog.dedupeKey, `bill:${owner.id}:%`));
    expect(mine.map((r) => r.dedupeKey)).toEqual([`bill:${owner.id}:${rent.id}:${tomorrow}`]);
    expect(mine.some((r) => r.dedupeKey.includes(salary.id) || r.dedupeKey.includes(gym.id))).toBe(false);
  });

  it("bills further away than the chosen days are not reminded yet", async () => {
    const later = addDays(todayIn("Asia/Dubai"), 5);
    const c = await createCommitment(ctx, { kind: "expense", name: "تأمين تجريبي", amount: "500", currency: "AED", frequency: "yearly", startDate: later });
    await runNotifications();
    expect(await getDb().select().from(notificationLog).where(like(notificationLog.dedupeKey, `bill:${owner.id}:${c.id}:%`))).toHaveLength(0);
  });
});

describe("M14-F04 declining a recurring suggestion", () => {
  it("hides the suggestion without touching any transaction, and can be undone", async () => {
    const count = async () => (await getDb().select({ id: transactions.id }).from(transactions).where(eq(transactions.tenantId, ws))).length;
    const before = await detectRecurring(ctx);
    const gym = before.find((c) => c.description === "Synthetic Gym")!;
    expect(gym).toBeDefined();
    const n = await count();
    await dismissRecurring(ctx, gym.key);
    await dismissRecurring(ctx, gym.key); // twice is harmless
    expect((await detectRecurring(ctx)).map((c) => c.key)).not.toContain(gym.key);
    expect(await count()).toBe(n);
    await undismissRecurring(ctx, gym.key);
    expect((await detectRecurring(ctx)).map((c) => c.key)).toContain(gym.key);
  });
});
