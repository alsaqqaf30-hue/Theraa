import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as goalsGet, POST as goalsPost } from "@/app/api/v1/workspaces/[workspaceId]/goals/route";
import { POST as fundingPost, PUT as fundingPut } from "@/app/api/v1/workspaces/[workspaceId]/goals/funding/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, notificationLog, transactions } from "@/server/db/schema";
import { contribute, createGoal, essentialSuggestion, goalScenario, listGoals, monthsLeft, setGoalStatus, withdraw } from "@/server/services/goals";
import { createAccount, periodSummary } from "@/server/services/ledger";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { postSyntheticExpense } from "../helpers/synthetic-ledger";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let today: string;
let bank: string;
let savings: string;

afterAll(async () => {
  await getDb().delete(notificationLog).where(eq(notificationLog.userId, owner.id));
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("goals-owner");
  stranger = await createVerifiedUser("goals-stranger");
  const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Goals owner" }, settings)).id;
  await createPersonalWorkspace({ userId: stranger.id, displayName: "S" }, settings);
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  today = todayIn("Asia/Dubai");
  bank = (await createAccount(ctx, { name: "حساب جاري أهداف", kind: "bank_current", currency: "AED", openingBalance: "20000" })).id;
  savings = (await createAccount(ctx, { name: "توفير أهداف", kind: "bank_savings", currency: "AED", openingBalance: "0" })).id;
});

const plusMonths = (d: string, n: number) => {
  const [y, m, day] = d.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.toISOString().slice(0, 7)}-${String(Math.min(day, last)).padStart(2, "0")}`;
};

describe("M18-F01/F05/F06 goal, progress and calculator", () => {
  it("monthsLeft counts whole months", () => {
    expect(monthsLeft("2026-12-06", "2027-06-06")).toBe(6);
    expect(monthsLeft("2026-12-06", "2027-06-05")).toBe(5);
    expect(monthsLeft("2026-12-06", "2026-12-10")).toBe(1);
  });

  it("a 10000 goal due in six months: 4000 saved → 40%, 6000 remaining, 1000 a month", async () => {
    const res = await callRoute(goalsPost, `/api/v1/workspaces/${ws}/goals`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { kind: "target", name: "سيارة", currency: "AED", amount: "10000", dueDate: plusMonths(today, 6), priority: 2 },
    });
    expect(res.status).toBe(201);
    const id = res.body.data.id;
    const r = await contribute(ctx, id, { amount: "4000", date: today });
    expect(r.goal).toMatchObject({ saved: "4000.00", percent: 40, remaining: "6000.00", monthsLeft: 6, requiredMonthly: "1000.00" });
    const s = await goalScenario(ctx, id, { monthly: "1500" });
    expect(s.projectedDate).toBe(plusMonths(today, 4));
  });
});

describe("M18-F02 emergency fund", () => {
  it("three months of 5000 essential spending → target 15000; suggestion averages the last 3 full months", async () => {
    const g = await createGoal(ctx, { kind: "emergency", name: "صندوق الطوارئ", currency: "AED", emergencyMonths: 3, essentialMonthly: "5000", priority: 1 });
    expect(g).toMatchObject({ target: "15000.00", emergencyMonths: 3, essentialMonthly: "5000.00", kind: "emergency" });
    const cat = (await getDb().insert(categories).values({ tenantId: ws, nameAr: "أساسيات أهداف", nameEn: "Goals essentials", kind: "expense" }).returning({ id: categories.id }))[0].id;
    const first = `${today.slice(0, 7)}-01`;
    for (const back of [1, 2, 3]) await postSyntheticExpense({ tenantId: ws, userId: owner.id, categoryId: cat, amountMinor: 300000n, date: plusMonths(first, -back) });
    expect((await essentialSuggestion(ctx)).monthlyAverage).toBe("3000.00");
  });
});

describe("M18-F03/F04/F07 contributions, withdrawals, over-allocation", () => {
  let tripId: string;
  let homeId: string;
  it("moving 500 to savings raises goal progress but not spending", async () => {
    const trip = await createGoal(ctx, { kind: "target", name: "رحلة", currency: "AED", amount: "3000", linkedAccountId: savings, priority: 2 });
    tripId = trip.id;
    const before = await periodSummary(ctx, addDays(today, -1), today);
    const r = await contribute(ctx, tripId, { amount: "500", date: today, fromAccountId: bank });
    expect(r.goal.saved).toBe("500.00");
    const after = await periodSummary(ctx, addDays(today, -1), today);
    expect(after.expenseMinor).toBe(before.expenseMinor);
    const kinds = (await getDb().select({ kind: transactions.kind }).from(transactions).where(eq(transactions.tenantId, ws))).map((x) => x.kind);
    expect(kinds).toContain("transfer");
  });

  it("withdrawing 200 of 500 leaves 300; more than set aside is refused", async () => {
    expect((await withdraw(ctx, tripId, { amount: "200", date: today })).goal.saved).toBe("300.00");
    await expect(withdraw(ctx, tripId, { amount: "301", date: today })).rejects.toMatchObject({ status: 400 });
  });

  it("two goals on the same account claiming more than its balance raise a warning (not a block)", async () => {
    const home = await createGoal(ctx, { kind: "target", name: "أثاث", currency: "AED", amount: "2000", linkedAccountId: savings, priority: 3 });
    homeId = home.id;
    const r = await contribute(ctx, homeId, { amount: "400", date: today });
    // savings balance 500; claims 300 + 400 = 700
    expect(r.warnings).toEqual([expect.objectContaining({ accountId: savings, claimed: "700.00", balance: "500.00", over: "200.00" })]);
  });
});

describe("M18-F08 auto-funding suggestion", () => {
  it("the high-priority goal is funded first, and nothing is saved until the plan is applied", async () => {
    const { items } = await listGoals(ctx);
    const em = items.find((g) => g.kind === "emergency")!;
    const suggest = await callRoute(fundingPost, `/api/v1/workspaces/${ws}/goals/funding`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { amount: "16000", currency: "AED" } });
    expect(suggest.status).toBe(200);
    expect(suggest.body.data.plan[0]).toEqual({ goalId: em.id, name: "صندوق الطوارئ", amount: "15000.00" });
    expect((await listGoals(ctx)).items.find((g) => g.id === em.id)!.saved).toBe("0.00");
    const apply = await callRoute(fundingPut, `/api/v1/workspaces/${ws}/goals/funding`, { method: "PUT", cookie: owner.cookie, params: { workspaceId: ws }, body: { date: today, plan: [suggest.body.data.plan[0]] } });
    expect(apply.status).toBe(200);
    expect((await listGoals(ctx)).items.find((g) => g.id === em.id)!).toMatchObject({ saved: "15000.00", status: "completed", percent: 100 });
  });
});

describe("M18-F09/F10 completion and scenario", () => {
  it("crossing 100% completes the goal and notifies once, even after dropping below and crossing again", async () => {
    const g = await createGoal(ctx, { kind: "target", name: "هاتف", currency: "AED", amount: "1000" });
    await contribute(ctx, g.id, { amount: "1000", date: today });
    await withdraw(ctx, g.id, { amount: "100", date: today });
    expect((await listGoals(ctx)).items.find((x) => x.id === g.id)!.status).toBe("active");
    await contribute(ctx, g.id, { amount: "100", date: today });
    const logs = await getDb().select().from(notificationLog).where(like(notificationLog.dedupeKey, `goal:${g.id}:%`));
    expect(logs).toHaveLength(1);
    await setGoalStatus(ctx, g.id, "archive");
    expect((await listGoals(ctx)).items.some((x) => x.id === g.id)).toBe(false);
  });

  it("a scenario never changes the live goal", async () => {
    const g = await createGoal(ctx, { kind: "target", name: "دورة", currency: "AED", amount: "6000", dueDate: plusMonths(today, 6) });
    const s = await goalScenario(ctx, g.id, { amount: "12000", dueDate: plusMonths(today, 12) });
    expect(s.scenario).toMatchObject({ target: "12000.00", requiredMonthly: "1000.00" });
    expect(s.live).toMatchObject({ target: "6000.00", requiredMonthly: "1000.00" });
    expect((await listGoals(ctx)).items.find((x) => x.id === g.id)!.target).toBe("6000.00");
  });

  it("another user cannot see or change these goals", async () => {
    expect((await callRoute(goalsGet, `/api/v1/workspaces/${ws}/goals`, { cookie: stranger.cookie, params: { workspaceId: ws } })).status).toBe(404);
  });
});
