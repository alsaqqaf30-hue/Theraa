import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as debtsPost } from "@/app/api/v1/workspaces/[workspaceId]/coaching/debts/route";
import { GET as cashflowGet } from "@/app/api/v1/workspaces/[workspaceId]/coaching/cashflow/route";
import { GET as reportGet } from "@/app/api/v1/workspaces/[workspaceId]/reports/[report]/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, goals as goalsTable } from "@/server/db/schema";
import { postDraft, saveDrafts } from "@/server/services/capture";
import { addStatement, createCard } from "@/server/services/cards";
import { cashflowWarning, debtGuidance, goalCoaching } from "@/server/services/coaching";
import { createCommitment } from "@/server/services/commitments";
import { contribute, createGoal } from "@/server/services/goals";
import { createAccount } from "@/server/services/ledger";
import { createRefund } from "@/server/services/ledger-ops";
import { createLoan } from "@/server/services/loans";
import { createMerchant } from "@/server/services/merchants";
import { merchantReport } from "@/server/services/reports";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { and, eq } from "drizzle-orm";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let bank: string;
let today: string;
const catId = async (key: string) => (await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, ws), eq(categories.systemKey, key))))[0].id;
const spend = async (description: string, amount: string, date = "2026-11-10") => {
  const [x] = await saveDrafts(ctx, "manual", [{ kind: "expense", amount, currency: "AED", date, categoryId: await catId("shopping"), financialAccountId: bank, description }], `c-${randomUUID()}`);
  return postDraft(ctx, x.id);
};

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("coach-owner");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Coaching" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  today = todayIn("Asia/Dubai");
  bank = (await createAccount(ctx, { kind: "bank_current", name: "بنك", currency: "AED", openingBalance: "500", openingDate: "2026-01-01" })).id;
});

describe("M22-F11 merchant report", () => {
  it("ranks merchants by net spending, merges directory spellings, nets refunds and keeps raw names", async () => {
    await createMerchant(ctx, { name: "Carrefour", aliases: ["CARREFOUR MOE", "Carrefour Mall of the Emirates"] });
    await spend("CARREFOUR MOE #123 DUBAI", "50");
    await spend("Carrefour Mall of the Emirates", "70");
    await spend("UBER TRIP 8812", "20");
    await spend("Uber trip", "15");
    const noon = await spend("Noon order", "200");
    await createRefund(ctx, noon.transactionId!, { amount: "30", date: "2026-11-12", description: "استرداد", eventKey: randomUUID() });
    const r = await merchantReport(ctx, "2026-11-01", "2026-11-30");
    expect(r.total).toBe("325.00");
    expect(r.rows.map((x) => [x.name, x.net, x.count])).toEqual([
      ["Noon order", "170.00", 1],
      ["Carrefour", "120.00", 2],
      [expect.stringMatching(/^uber trip/i), "35.00", 2],
    ]);
    const noonRow = r.rows[0];
    expect(noonRow.refunds).toBe("30.00");
    expect(noonRow.refundCount).toBe(1);
    expect(noonRow.listed).toBe(false);
    const c = r.rows[1];
    expect(c.listed).toBe(true);
    expect(c.spellings.map((s) => s.text).sort()).toEqual(["CARREFOUR MOE #123 DUBAI", "Carrefour Mall of the Emirates"]);
    const sum = r.rows.reduce((s, x) => s + Number(x.net), 0);
    expect(sum.toFixed(2)).toBe(r.total);
    const api = await callRoute(reportGet, `/api/v1/workspaces/${ws}/reports/merchants`, { cookie: owner.cookie, params: { workspaceId: ws, report: "merchants" }, query: "?from=2026-11-01&to=2026-11-30" });
    expect(api.status).toBe(200);
    expect((api.body as { data: { rows: unknown[] } }).data.rows).toHaveLength(3);
  });
});

describe("M10-F12 cash-flow warning", () => {
  it("names the shortfall date, deficit and the scheduled items behind it", async () => {
    // Bank: 500 − 355 + 30 = 175 today. A 300 bill in 5 days and 50 income in 2 days.
    await createCommitment(ctx, { kind: "expense", name: "إيجار المستودع", amount: "300", currency: "AED", frequency: "monthly", startDate: addDays(today, 5) });
    await createCommitment(ctx, { kind: "income", name: "دخل جانبي", amount: "50", currency: "AED", frequency: "monthly", startDate: addDays(today, 2) });
    const w = await cashflowWarning(ctx, { horizon: "d7" });
    expect(w.status).toBe("shortfall");
    expect(w.opening).toBe("175.00");
    expect(w.shortfall).toEqual({ date: addDays(today, 5), balance: "-75.00", deficit: "75.00" });
    expect(w.causes[0]).toMatchObject({ label: "إيجار المستودع", amount: "300.00", date: addDays(today, 5), direction: "out" });
    expect(w.inflowsBefore[0]).toMatchObject({ label: "دخل جانبي", amount: "50.00" });
    expect(w.summaryAr).toContain(addDays(today, 5));
    expect(w.summaryAr).toContain("300.00");
    expect(w.summaryAr).toContain("75.00");
    const api = await callRoute(cashflowGet, `/api/v1/workspaces/${ws}/coaching/cashflow`, { cookie: owner.cookie, params: { workspaceId: ws }, query: "?horizon=d7" });
    expect((api.body as { data: { status: string } }).data.status).toBe("shortfall");
  });

  it("says there is no shortfall when the balance stays above the reserve", async () => {
    const w = await cashflowWarning(ctx, { horizon: "d7" });
    expect(w.status).toBe("shortfall");
    const nb = await createAccount(ctx, { kind: "bank_savings", name: "توفير", currency: "AED", openingBalance: "1000", openingDate: "2026-01-01" });
    expect(nb.id).toBeTruthy();
    const ok = await cashflowWarning(ctx, { horizon: "d7" });
    expect(ok.status).toBe("ok");
    expect(ok.summaryAr).toContain("لا يوجد عجز");
  });
});

describe("M10-F13 debt payoff guidance", () => {
  let loanId: string;
  let cardId: string;
  it("compares both strategies over loans and cards and flags missing rates", async () => {
    loanId = (await createLoan(ctx, { direction: "borrowed", counterparty: "قرض السيارة", amount: "6000", currency: "AED", annualRate: "8", termMonths: 12, startDate: today })).id;
    cardId = (await createCard(ctx, { name: "بطاقة ذهبية", currency: "AED", limit: "5000", openingBalance: "1000" })).id;
    const r = await debtGuidance(ctx, { monthlyBudget: "1500" });
    expect(r.status).toBe("ok");
    expect(r.missingRates.map((m) => m.id)).toEqual([cardId]);
    const card = r.startingBalances.find((d) => d.id === cardId)!;
    expect(card.minimum).toBe("50.00"); // 5% of 1000, no statement
    expect(r.plans.map((p) => p.strategy)).toEqual(["avalanche", "snowball"]);
    expect(r.assumptions.join(" ")).toContain("نسبة غير معروفة");
    // Reproducible: the same input gives the same result.
    const again = await debtGuidance(ctx, { monthlyBudget: "1500" });
    expect(again.plans).toEqual(r.plans);
  });

  it("uses entered rates: with a 30% card the avalanche pays the card first and saves interest", async () => {
    const r = await debtGuidance(ctx, { monthlyBudget: "1500", rates: { [cardId]: "30" } });
    expect(r.missingRates).toEqual([]);
    const av = r.plans.find((p) => p.strategy === "avalanche")!;
    expect(av.order[0].id).toBe(cardId);
    expect(Number(r.comparison!.interestSavedByAvalanche)).toBeGreaterThanOrEqual(0);
    await addStatement(ctx, cardId, { closeDate: addDays(today, -3), statementBalance: "1000", minimumDue: "120" });
    const s = await debtGuidance(ctx, { monthlyBudget: "1500", rates: { [cardId]: "30" } });
    expect(s.startingBalances.find((d) => d.id === cardId)!.minimum).toBe("120.00");
  });

  it("rejects a budget below the minimum payments (route 400)", async () => {
    const res = await callRoute(debtsPost, `/api/v1/workspaces/${ws}/coaching/debts`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { monthlyBudget: "10" } });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain("minimum payments");
    expect(loanId).toBeTruthy();
  });
});

describe("M10-F14 goal coaching", () => {
  it("is advisory: shows pace, needed monthly and options without changing the goal", async () => {
    const due = addDays(today, 190);
    const g = await createGoal(ctx, { kind: "target", name: "سفر", currency: "AED", amount: "6000", dueDate: due });
    await contribute(ctx, g.id, { amount: "300", date: today });
    const before = await getDb().select().from(goalsTable).where(eq(goalsTable.id, g.id));
    const r = await goalCoaching(ctx, { goalId: g.id });
    expect(r.advisory).toBe(true);
    const x = r.goals[0];
    expect(x.status).toBe("behind");
    expect(x.recentMonthlyPace).toBe("100.00");
    expect(x.options.map((o) => o.type)).toEqual(["raise_monthly", "move_date", "lower_target"]);
    expect(x.options[0].value).toBe(x.requiredMonthly);
    const after = await getDb().select().from(goalsTable).where(eq(goalsTable.id, g.id));
    expect(after).toEqual(before);
  });
});
