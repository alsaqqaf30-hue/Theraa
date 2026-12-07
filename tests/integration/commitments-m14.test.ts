import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUT as deadlinesPut } from "@/app/api/v1/workspaces/[workspaceId]/commitments/[commitmentId]/route";
import { POST as occPost } from "@/app/api/v1/workspaces/[workspaceId]/commitments/[commitmentId]/occurrences/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { notificationLog, notificationPrefs } from "@/server/db/schema";
import { createCommitment, prepareOccurrenceDraft, rescheduleOccurrence, setCommitmentStatus, skipOccurrence, upcomingOccurrences } from "@/server/services/commitments";
import { runNotifications, saveNotificationPrefs } from "@/server/services/notifications";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let today: string;

afterAll(async () => {
  await getDb().delete(notificationLog).where(eq(notificationLog.userId, owner.id));
  await getDb().delete(notificationPrefs).where(eq(notificationPrefs.userId, owner.id));
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("m14-owner");
  stranger = await createVerifiedUser("m14-stranger");
  const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "M14 owner" }, settings)).id;
  await createPersonalWorkspace({ userId: stranger.id, displayName: "Stranger" }, settings);
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  today = todayIn("Asia/Dubai");
});

const plusMonth = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  const nm = m === 12 ? 1 : m + 1;
  const ny = m === 12 ? y + 1 : y;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
};

describe("M14-F07 move one occurrence", () => {
  it("moving one rent occurrence leaves later rent dates unchanged", async () => {
    const start = addDays(today, 3);
    const rent = await createCommitment(ctx, { kind: "expense", name: "إيجار تجريبي M14", amount: "4000", currency: "AED", frequency: "monthly", startDate: start, monthEndRule: "last_day" });
    const moved = addDays(start, 2);
    const res = await callRoute(occPost, `/api/v1/workspaces/${ws}/commitments/${rent.id}/occurrences`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws, commitmentId: rent.id }, body: { action: "reschedule", dueDate: start, newDate: moved },
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ commitmentId: rent.id, dueDate: start, movedTo: moved });
    const mine = (await upcomingOccurrences(ctx, 70)).items.filter((o) => o.commitmentId === rent.id);
    expect(mine[0]).toMatchObject({ dueDate: start, movedTo: moved, state: "planned" });
    expect(mine[1]).toMatchObject({ dueDate: plusMonth(start), movedTo: null });
    // Actions keep the original key: preparing the moved one works.
    const draft = await prepareOccurrenceDraft(ctx, rent.id, start);
    expect(draft).toBeTruthy();
    // Moving back to the original date removes the exception.
    await rescheduleOccurrence(ctx, rent.id, plusMonth(start), addDays(plusMonth(start), 1));
    await rescheduleOccurrence(ctx, rent.id, plusMonth(start), plusMonth(start));
    const again = (await upcomingOccurrences(ctx, 70)).items.filter((o) => o.commitmentId === rent.id);
    expect(again[1]).toMatchObject({ dueDate: plusMonth(start), movedTo: null });
  });

  it("refuses a skipped occurrence, a date that is not on the schedule, and more than a year away", async () => {
    const start = addDays(today, 4);
    const c = await createCommitment(ctx, { kind: "expense", name: "نت تجريبي", amount: "300", currency: "AED", frequency: "monthly", startDate: start });
    await skipOccurrence(ctx, c.id, start);
    await expect(rescheduleOccurrence(ctx, c.id, start, addDays(start, 1))).rejects.toMatchObject({ status: 409 });
    await expect(rescheduleOccurrence(ctx, c.id, addDays(start, 1), addDays(start, 2))).rejects.toMatchObject({ status: 400 });
    await expect(rescheduleOccurrence(ctx, c.id, plusMonth(start), addDays(start, 400))).rejects.toMatchObject({ status: 400 });
  });

  it("the bill reminder follows the moved date", async () => {
    const tomorrow = addDays(today, 1);
    const a = await createCommitment(ctx, { kind: "expense", name: "كهرباء تجريبية", amount: "500", currency: "AED", frequency: "monthly", startDate: tomorrow });
    await rescheduleOccurrence(ctx, a.id, tomorrow, addDays(today, 6)); // pushed out of the 1-day window
    const b = await createCommitment(ctx, { kind: "expense", name: "ماء تجريبي", amount: "120", currency: "AED", frequency: "monthly", startDate: addDays(today, 6) });
    await rescheduleOccurrence(ctx, b.id, addDays(today, 6), tomorrow); // pulled into it
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "off", channel: "push", billReminders: true, billDaysBefore: 1 });
    await runNotifications();
    const keys = (await getDb().select().from(notificationLog).where(like(notificationLog.dedupeKey, `bill:${owner.id}:%`))).map((r) => r.dedupeKey);
    expect(keys).toContain(`bill:${owner.id}:${b.id}:${tomorrow}`);
    expect(keys.some((k) => k.includes(a.id))).toBe(false);
  });
});

describe("M14-F05 trial and cancel-by alerts", () => {
  it("a trial ending tomorrow is reminded once; a later cancel-by waits; a cancelled subscription is silent", async () => {
    const tomorrow = addDays(today, 1);
    const trial = await createCommitment(ctx, { kind: "expense", name: "بث تجريبي", amount: "35", currency: "AED", frequency: "monthly", startDate: addDays(today, 10), trialEndsOn: tomorrow });
    expect(trial).toMatchObject({ trialEndsOn: tomorrow, cancelBy: null });
    const later = await createCommitment(ctx, { kind: "expense", name: "مجلة تجريبية", amount: "20", currency: "AED", frequency: "yearly", startDate: addDays(today, 20), cancelBy: addDays(today, 5) });
    const gone = await createCommitment(ctx, { kind: "expense", name: "تطبيق ملغى", amount: "10", currency: "AED", frequency: "monthly", startDate: addDays(today, 10), trialEndsOn: tomorrow });
    await setCommitmentStatus(ctx, gone.id, "cancelled");
    await runNotifications();
    await runNotifications();
    const rows = await getDb().select().from(notificationLog).where(like(notificationLog.dedupeKey, `deadline:${owner.id}:%`));
    expect(rows.map((r) => r.dedupeKey)).toEqual([`deadline:${owner.id}:${trial.id}:trial:${tomorrow}`]);
    expect(rows[0].kind).toBe("trial_reminder");
    expect(rows.some((r) => r.dedupeKey.includes(later.id) || r.dedupeKey.includes(gone.id))).toBe(false);
  });

  it("deadlines can be set and cleared by the workspace only", async () => {
    const c = await createCommitment(ctx, { kind: "expense", name: "سحابة تجريبية", amount: "15", currency: "AED", frequency: "monthly", startDate: addDays(today, 3) });
    const put = (u: TestUser, body: unknown) => callRoute(deadlinesPut, `/api/v1/workspaces/${ws}/commitments/${c.id}`, { method: "PUT", cookie: u.cookie, params: { workspaceId: ws, commitmentId: c.id }, body });
    const ok = await put(owner, { trialEndsOn: addDays(today, 7), cancelBy: addDays(today, 6) });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ trialEndsOn: addDays(today, 7), cancelBy: addDays(today, 6) });
    expect((await put(owner, { trialEndsOn: null, cancelBy: null })).body.data).toMatchObject({ trialEndsOn: null, cancelBy: null });
    expect((await put(stranger, { trialEndsOn: null, cancelBy: null })).status).toBe(404);
    expect((await put(owner, { trialEndsOn: "2026-13-40", cancelBy: null })).status).toBe(400);
  });
});
