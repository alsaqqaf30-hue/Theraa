import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as movePost } from "@/app/api/v1/workspaces/[workspaceId]/budget-plan/envelopes/move/route";
import { GET as planGet } from "@/app/api/v1/workspaces/[workspaceId]/budget-plan/route";
import { PUT as targetPut } from "@/app/api/v1/workspaces/[workspaceId]/budget-plan/targets/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, transactions } from "@/server/db/schema";
import { createBudget } from "@/server/services/budgets";
import {
  allocate, annualPlan, applyAllocation, applyTemplate, createPeriodBudget, envelopes, listPeriodBudgets, monthPlan, monthlyAverages, rollover,
  saveTemplate, savingsScenario, setEnvelopePolicy, setTarget, suggestAllocation,
} from "@/server/services/budgetplan";
import { postDraft, saveDrafts } from "@/server/services/capture";
import { createAccount, listAccounts } from "@/server/services/ledger";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { and, eq, sql } from "drizzle-orm";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let bank: string;
let groceries: string;
let dining: string;
let salary: string;
let parent: string;
let childA: string;
let childB: string;

const catId = async (key: string) => (await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, ws), eq(categories.systemKey, key))))[0].id;
async function post(kind: "income" | "expense", categoryId: string, amount: string, date: string) {
  const [d] = await saveDrafts(ctx, "manual", [{ kind, amount, currency: "AED", date, categoryId, financialAccountId: bank, description: `bp ${amount}` }], `bp-${randomUUID()}`);
  return (await postDraft(ctx, d.id)).transactionId!;
}
const txnCount = async () => ((await getDb().select({ n: sql<number>`count(*)::int` }).from(transactions).where(eq(transactions.tenantId, ws)))[0].n);

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("bp-owner");
  stranger = await createVerifiedUser("bp-stranger");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Plan owner" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  bank = (await createAccount(ctx, { kind: "bank_current", name: "بنك الخطة", currency: "AED", openingBalance: "1000", openingDate: "2025-12-31" })).id;
  groceries = await catId("groceries");
  dining = await catId("dining");
  salary = await catId("salary");
  parent = await catId("transport");
  childA = await catId("transport_fuel");
  childB = await catId("transport_taxi");
});

describe("M12-F01/F02/F03/F15 targets", () => {
  it("a 1000 groceries target shows in its month; income targets stay apart from actual income", async () => {
    await createBudget(ctx, { categoryId: groceries, month: "2026-03", amount: "1000" });
    await setTarget(ctx, { categoryId: salary, amount: "12000" });
    await post("income", salary, "11000", "2026-03-25");
    const p = await monthPlan(ctx, "2026-03");
    expect(p.expense.find((r) => r.categoryId === groceries)).toMatchObject({ target: "1000.00", source: "budget" });
    expect(p.income.find((r) => r.categoryId === salary)).toMatchObject({ target: "12000.00", actual: "11000.00", variance: "-1000.00" });
    expect((await monthPlan(ctx, "2026-04")).expense.find((r) => r.categoryId === groceries)).toBeUndefined();
  });

  it("monthly 500 gives annual 6000; a seasonal month and a snoozed month change only themselves", async () => {
    const r = await callRoute(targetPut, `/api/v1/workspaces/${ws}/budget-plan/targets`, { method: "PUT", cookie: owner.cookie, params: { workspaceId: ws }, body: { categoryId: dining, amount: "500" } });
    expect(r.status).toBe(200);
    expect((await annualPlan(ctx, 2026)).rows.find((x) => x.categoryId === dining)?.annual).toBe("6000.00");
    await setTarget(ctx, { categoryId: dining, month: "2026-12", amount: "900" });
    await setTarget(ctx, { categoryId: dining, month: "2026-07", snoozed: true });
    const y = (await annualPlan(ctx, 2026)).rows.find((x) => x.categoryId === dining)!;
    expect(y.annual).toBe("5900.00"); // 500 × 10 + 900 + 0
    expect(y.monthly[6]).toBe("0.00");
    expect(y.monthly[7]).toBe("500.00"); // the month after the snooze is intact
    expect(y.overrides).toBe(2);
    const denied = await callRoute(targetPut, `/api/v1/workspaces/${ws}/budget-plan/targets`, { method: "PUT", cookie: stranger.cookie, params: { workspaceId: ws }, body: { categoryId: dining, amount: "1" } });
    expect(denied.status).toBe(404);
  });
});

describe("M12-F06/F07 variance and hierarchy", () => {
  it("actual 120 vs 100 shows +20, +20% and 120% utilization", async () => {
    await setTarget(ctx, { categoryId: groceries, month: "2026-05", amount: "100" });
    await post("expense", groceries, "120", "2026-05-03");
    const g = (await monthPlan(ctx, "2026-05")).expense.find((r) => r.categoryId === groceries)!;
    expect([g.variance, g.variancePct, g.utilization, g.over]).toEqual(["20.00", "20.00", "120.00", "20.00"]);
  });

  it("child budgets 100 and 200 roll to 300; the parent is not added again", async () => {
    await setTarget(ctx, { categoryId: childA, month: "2026-05", amount: "100" });
    await setTarget(ctx, { categoryId: childB, month: "2026-05", amount: "200" });
    const p = await monthPlan(ctx, "2026-05");
    expect(p.expense.find((r) => r.categoryId === parent)).toMatchObject({ target: "300.00", source: "children" });
    // top-level: groceries 100 + transport 300 + dining 500 (standing)
    expect(p.totals.expense.target).toBe("900.00");
  });
});

describe("M12-F04/F05 periods and averages", () => {
  it("a weekly budget counts only its week and never enters the monthly figures", async () => {
    await createPeriodBudget(ctx, { categoryId: dining, period: "week", startDate: "2026-06-01", amount: "100" });
    await post("expense", dining, "60", "2026-06-03");
    await post("expense", dining, "70", "2026-06-20");
    const w = (await listPeriodBudgets(ctx)).find((x) => x.period === "week")!;
    expect(w).toMatchObject({ endDate: "2026-06-07", spent: "60.00", remaining: "40.00" });
    expect((await monthPlan(ctx, "2026-06")).expense.find((r) => r.categoryId === dining)).toMatchObject({ target: "500.00", actual: "130.00" });
  });

  it("three months with 300 total average 100, counting a zero month", async () => {
    await post("expense", childA, "100", "2026-08-02");
    await post("expense", childA, "200", "2026-10-02");
    const a = await monthlyAverages(ctx, "2026-08", "2026-10", childA);
    expect(a.rows[0].months.map((m) => m.actual)).toEqual(["100.00", "0.00", "200.00"]);
    expect([a.rows[0].total, a.rows[0].average]).toEqual(["300.00", "100.00"]);
    const r = await callRoute(planGet, `/api/v1/workspaces/${ws}/budget-plan`, { cookie: owner.cookie, params: { workspaceId: ws }, query: `?view=averages&from=2026-08&to=2026-10&categoryId=${childA}` });
    expect(r.status).toBe(200);
  });
});

describe("M12-F09-F12 envelopes", () => {
  it("cash 1000 with 700 assigned leaves 300 unassigned and is not an expense", async () => {
    const cash = (await listAccounts(ctx)).find((a) => a.id === bank)!.balanceMinor!;
    // bring the bank to exactly 1000 for the registry example
    const e0 = await envelopes(ctx, "2027-01");
    expect(e0.available).toBe((Number(cash) / 100).toFixed(2));
    const extra = Number(cash) / 100 - 1000;
    await post("expense", groceries, extra.toFixed(2), "2026-12-30");
    const before = await txnCount();
    const e = await allocate(ctx, { month: "2027-01", categoryId: groceries, amount: "700" });
    expect([e.available, e.assigned, e.unassigned]).toEqual(["1000.00", "700.00", "300.00"]);
    expect(await txnCount()).toBe(before);
    await expect(allocate(ctx, { month: "2027-01", categoryId: dining, amount: "301" })).rejects.toMatchObject({ status: 400 });
  });

  it("moving 50 between envelopes leaves bank cash alone", async () => {
    const r = await callRoute(movePost, `/api/v1/workspaces/${ws}/budget-plan/envelopes/move`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { month: "2027-01", fromCategoryId: groceries, toCategoryId: dining, amount: "50" } });
    expect(r.status).toBe(200);
    const e = await envelopes(ctx, "2027-01");
    expect(e.rows.find((x) => x.categoryId === groceries)?.allocated).toBe("650.00");
    expect(e.rows.find((x) => x.categoryId === dining)?.allocated).toBe("50.00");
    expect(e.available).toBe("1000.00");
  });

  it("auto-allocation consumes the unassigned cash once", async () => {
    const s = await suggestAllocation(ctx, "2027-01"); // dining standing target 500, has 50
    expect(s.items.find((x) => x.categoryId === dining)?.add).toBe("300.00"); // capped by 300 unassigned
    const a = await applyAllocation(ctx, "2027-01");
    expect(a.envelopes.unassigned).toBe("0.00");
    const again = await applyAllocation(ctx, "2027-01");
    expect(again.applied).toEqual([]);
  });

  it("a 20 unused carry-over becomes next month's allocation, once", async () => {
    await setEnvelopePolicy(ctx, { categoryId: groceries, policy: "carry" });
    await allocate(ctx, { month: "2027-01", categoryId: groceries, amount: "100" });
    await post("expense", groceries, "80", "2027-01-10");
    const r1 = await rollover(ctx, "2027-01");
    expect(r1.done).toEqual([{ categoryId: groceries, policy: "carry", amount: "20.00" }]);
    expect((await envelopes(ctx, "2027-02")).rows.find((x) => x.categoryId === groceries)?.allocated).toBe("20.00");
    expect((await rollover(ctx, "2027-01")).done).toEqual([]);
    await setEnvelopePolicy(ctx, { categoryId: dining, policy: "refill", refill: "250" });
    await rollover(ctx, "2027-02");
    expect((await envelopes(ctx, "2027-03")).rows.find((x) => x.categoryId === dining)?.allocated).toBe("250.00");
  });
});

describe("M12-F14 templates", () => {
  it("copying targets to another month and another workspace copies no transactions", async () => {
    const id = await saveTemplate(ctx, { name: "مايو", month: "2026-05" });
    const before = await txnCount();
    const preview = await applyTemplate(ctx, id, ctx, "2026-09", false);
    expect(preview.applied).toBe(false);
    expect((await monthPlan(ctx, "2026-09")).expense.find((r) => r.categoryId === childA)).toBeUndefined();
    await applyTemplate(ctx, id, ctx, "2026-09", true);
    expect((await monthPlan(ctx, "2026-09")).expense.find((r) => r.categoryId === parent)?.target).toBe("300.00");
    expect(await txnCount()).toBe(before);
    const biz = async (n: string) => {
      const w = await createBusinessWorkspace({ userId: owner.id, displayName: "Owner" }, { legalName: `BP ${n} LLC`, baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" });
      return (await resolveWorkspaceAccess(owner.id, w.id))!;
    };
    const b1 = await biz("One");
    const b2 = await biz("Two");
    const mk = (await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, b1.tenantId), eq(categories.systemKey, "marketing"))))[0].id;
    await setTarget(b1, { categoryId: mk, month: "2026-05", amount: "750" });
    const tid = await saveTemplate(b1, { name: "تسويق", month: "2026-05" });
    const res = await applyTemplate(b1, tid, b2, "2026-06", true);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].matched).toBe(true);
    expect((await monthPlan(b2, "2026-06")).totals.expense.target).toBe("750.00");
  });
});

describe("M12-F16 savings scenario", () => {
  it("prorates partial months by days, February included", async () => {
    // targets in Feb 2027: salary 12000 standing, dining 500 standing, groceries none
    const s = await savingsScenario(ctx, { from: "2027-02-15", to: "2027-03-31", savingsTarget: "2800" });
    const feb = s.rows[0];
    expect([feb.days, feb.coveredDays]).toEqual([28, 14]);
    expect(feb.income).toBe("6000.00");
    expect(feb.expense).toBe("250.00");
    expect(feb.savingsTarget).toBe("1400.00");
    expect(s.rows[1].savingsTarget).toBe("2800.00");
    expect(s.savingsTarget).toBe("4200.00");
    expect(s.meets).toBe(true);
  });
});
