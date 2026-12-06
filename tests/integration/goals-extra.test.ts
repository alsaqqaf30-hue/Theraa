import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PATCH as goalPatch } from "@/app/api/v1/workspaces/[workspaceId]/goals/[goalId]/route";
import { POST as groupPost } from "@/app/api/v1/workspaces/[workspaceId]/savings-groups/[groupId]/route";
import { POST as groupsPost } from "@/app/api/v1/workspaces/[workspaceId]/savings-groups/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { notificationLog, notificationPrefs } from "@/server/db/schema";
import { computeChallenge, contribute, createGoal } from "@/server/services/goals";
import { createAccount, listAccounts, periodSummary } from "@/server/services/ledger";
import { inQuietHours, runNotifications, saveNotificationPrefs } from "@/server/services/notifications";
import { contributeRound, createGroup, receivePayout } from "@/server/services/savings-groups";
import { createCommitment } from "@/server/services/commitments";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let today: string;
let bank: string;

const bal = async (id: string) => (await listAccounts(ctx)).find((a) => a.id === id)!.balanceMinor!;

afterAll(async () => {
  await getDb().delete(notificationLog).where(eq(notificationLog.userId, owner.id));
  await getDb().delete(notificationPrefs).where(eq(notificationPrefs.userId, owner.id));
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("goals-extra");
  const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Goals extra" }, settings)).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  today = todayIn("Asia/Dubai");
  bank = (await createAccount(ctx, { name: "حساب جمعية", kind: "bank_current", currency: "AED", openingBalance: "10000" })).id;
});

describe("M18-F09 milestones", () => {
  it("crossing 50% notifies once; 100% completes once", async () => {
    const g = await createGoal(ctx, { kind: "target", name: "مرحلة", currency: "AED", amount: "1000", milestones: [50, 25, 50] });
    expect(g.milestones).toEqual([25, 50]);
    await contribute(ctx, g.id, { amount: "600", date: today });
    await contribute(ctx, g.id, { amount: "100", date: today });
    const r = await contribute(ctx, g.id, { amount: "300", date: today });
    expect(r.goal.reachedMilestones).toEqual([25, 50]);
    const logs = await getDb().select().from(notificationLog).where(and(eq(notificationLog.userId, owner.id), like(notificationLog.dedupeKey, `goal:${g.id}:%`)));
    expect(logs.map((l) => l.dedupeKey).sort()).toEqual([`goal:${g.id}:completed`, `goal:${g.id}:milestone:25`, `goal:${g.id}:milestone:50`]);
  });

  it("milestones can be changed through the API; more than 5 is refused", async () => {
    const g = await createGoal(ctx, { kind: "target", name: "تعديل", currency: "AED", amount: "100" });
    const ok = await callRoute(goalPatch, `/api/v1/workspaces/${ws}/goals/${g.id}`, { method: "PATCH", cookie: owner.cookie, params: { workspaceId: ws, goalId: g.id }, body: { action: "milestones", milestones: [75] } });
    expect(ok.status).toBe(200);
    expect(ok.body.data.milestones).toEqual([75]);
    const bad = await callRoute(goalPatch, `/api/v1/workspaces/${ws}/goals/${g.id}`, { method: "PATCH", cookie: owner.cookie, params: { workspaceId: ws, goalId: g.id }, body: { action: "milestones", milestones: [1, 2, 3, 4, 5, 6] } });
    expect(bad.status).toBe(400);
  });
});

describe("M18-F12 challenges", () => {
  it("a missed week breaks the streak without inventing a debit", () => {
    const c = { period: "weekly" as const, targetMinor: 10_000n, startDate: "2026-11-02" }; // Monday
    const allocs = [
      { amountMinor: 10_000n, allocatedOn: "2026-11-03" },
      { amountMinor: 12_000n, allocatedOn: "2026-11-10" },
      // week of 2026-11-16 missed
      { amountMinor: 10_000n, allocatedOn: "2026-11-24" },
      { amountMinor: 10_000n, allocatedOn: "2026-12-01" },
    ];
    const v = computeChallenge(c, allocs, "2026-12-06", "AED");
    expect(v.streak).toBe(2);
    expect(v.best).toBe(2);
    expect(v.history.find((h) => h.from === "2026-11-16")).toMatchObject({ saved: "0.00", met: false });
    expect(allocs).toHaveLength(4); // nothing added
  });

  it("the API sets a challenge and reports the current period", async () => {
    const g = await createGoal(ctx, { kind: "target", name: "تحدي", currency: "AED", amount: "5000" });
    await contribute(ctx, g.id, { amount: "200", date: today });
    const res = await callRoute(goalPatch, `/api/v1/workspaces/${ws}/goals/${g.id}`, { method: "PATCH", cookie: owner.cookie, params: { workspaceId: ws, goalId: g.id }, body: { action: "challenge", period: "monthly", amount: "150", startDate: `${today.slice(0, 7)}-01` } });
    expect(res.status).toBe(200);
    expect(res.body.data.challenge).toMatchObject({ streak: 1, current: { saved: "200.00", met: true } });
  });
});

describe("M18-F11 جمعية", () => {
  it("contributions are not expenses; the payout clears the claim and is not income", async () => {
    const before = await periodSummary(ctx, "2000-01-01", "2100-01-01");
    const bankBefore = await bal(bank);
    const res = await callRoute(groupsPost, `/api/v1/workspaces/${ws}/savings-groups`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws },
      body: { name: "جمعية العائلة", members: 4, contribution: "500", currency: "AED", startDate: addDays(today, -40), myTurn: 2, cashAccountId: bank },
    });
    expect(res.status).toBe(201);
    const id = res.body.data.id;
    expect(res.body.data).toMatchObject({ payout: "2000.00", remainingCommitments: "2000.00", expectedReceipt: { round: 2, amount: "2000.00", received: false } });
    expect(res.body.data.rounds[0].overdue).toBe(true);

    await contributeRound(ctx, id, { round: 1, date: today });
    const g2 = await contributeRound(ctx, id, { round: 2, date: today });
    expect(g2).toMatchObject({ claim: "1000.00", remainingCommitments: "1000.00", contributedCount: 2 });
    const dup = await callRoute(groupPost, `/api/v1/workspaces/${ws}/savings-groups/${id}`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, groupId: id }, body: { action: "contribute", round: 2, date: today } });
    expect(dup.status).toBe(409);

    const paid = await receivePayout(ctx, id, { date: today });
    expect(paid).toMatchObject({ claim: "-1000.00", expectedReceipt: { received: true } });
    await contributeRound(ctx, id, { round: 3, date: today });
    const done = await contributeRound(ctx, id, { round: 4, date: today });
    expect(done).toMatchObject({ claim: "0.00", state: "finished", remainingCommitments: "0.00" });

    const after = await periodSummary(ctx, "2000-01-01", "2100-01-01");
    expect(after.incomeMinor).toBe(before.incomeMinor);
    expect(after.expenseMinor).toBe(before.expenseMinor);
    expect(await bal(bank)).toBe(bankBefore); // paid 4 × 500, received 2000
    const again = await callRoute(groupPost, `/api/v1/workspaces/${ws}/savings-groups/${id}`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, groupId: id }, body: { action: "payout", date: today } });
    expect(again.status).toBe(409);
  });

  it("refuses a turn outside the group", async () => {
    await expect(createGroup(ctx, { name: "خطأ", members: 3, contribution: "100", currency: "AED", startDate: today, myTurn: 4, cashAccountId: bank })).rejects.toThrow();
  });
});

describe("M13-F07 quiet hours", () => {
  it("wraps midnight", () => {
    expect(inQuietHours(23, 22, 7)).toBe(true);
    expect(inQuietHours(3, 22, 7)).toBe(true);
    expect(inQuietHours(7, 22, 7)).toBe(false);
    expect(inQuietHours(14, 13, 15)).toBe(true);
    expect(inQuietHours(14, null, null)).toBe(false);
  });

  it("a reminder is held during quiet hours and sent on the opted-in channel after they end", async () => {
    const due = addDays(today, 1);
    const c = await createCommitment(ctx, { kind: "expense", name: "فاتورة هادئة", amount: "50", currency: "AED", frequency: "monthly", startDate: due });
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "off", channel: "whatsapp", billReminders: true, billDaysBefore: 1, quietStart: 22, quietEnd: 7 });
    const dubai = (h: number) => new Date(`${today}T${String(h).padStart(2, "0")}:30:00+04:00`);
    await runNotifications(dubai(23));
    const key = `bill:${owner.id}:${c.id}:${due}`;
    expect(await getDb().select().from(notificationLog).where(eq(notificationLog.dedupeKey, key))).toHaveLength(0);
    await runNotifications(dubai(8));
    const sent = await getDb().select().from(notificationLog).where(eq(notificationLog.dedupeKey, key));
    expect(sent).toHaveLength(1);
    expect(sent[0].channel).toBe("whatsapp");
  });

  it("start and end must be set together", async () => {
    await expect(saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "off", channel: "push", quietStart: 22 })).rejects.toThrow();
  });
});
