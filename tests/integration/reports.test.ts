import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as reportGet } from "@/app/api/v1/workspaces/[workspaceId]/reports/[report]/route";
import { DELETE as viewDelete } from "@/app/api/v1/workspaces/[workspaceId]/report-views/[viewId]/route";
import { GET as viewsGet, POST as viewsPost } from "@/app/api/v1/workspaces/[workspaceId]/report-views/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories } from "@/server/db/schema";
import { createAsset, recordTrade } from "@/server/services/assets";
import { createBudget } from "@/server/services/budgets";
import { createAccount, postCapturedTransaction } from "@/server/services/ledger";
import { createTransfer } from "@/server/services/ledger-ops";
import { createLoan } from "@/server/services/loans";
import { analytics, balanceSheetComparison, budgetVariance, cashFlowStatement, comparePeriods, monthsInRange, netWorthHistory, pctChange, ratio, tagReport } from "@/server/services/reports";
import { setTransactionMeta } from "@/server/services/txn-meta";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { TEST_BASE_URL } from "../helpers/test-config";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let bank: string;
let savings: string;
let food: string;
let fuel: string;
let salary: string;

const post = (kind: "expense" | "income", amount: bigint, date: string, categoryId: string, accountId = bank) =>
  getDb().transaction((tx) => postCapturedTransaction(tx, ctx, { id: crypto.randomUUID(), kind, amountMinor: amount, currency: "AED", occurredOn: date, categoryId, financialAccountId: accountId, description: "تجريبي", fxRate: null, channel: "manual" }));

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("reports-owner");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Reports" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  // Opening balance dated by creation (today); the fixture months below are in 2025.
  bank = (await createAccount(ctx, { name: "جاري", kind: "bank_current", currency: "AED", openingBalance: "0" })).id;
  savings = (await createAccount(ctx, { name: "توفير", kind: "bank_savings", currency: "AED", openingBalance: "0" })).id;
  const cats = await getDb().select().from(categories).where(eq(categories.tenantId, ws));
  const exp = cats.filter((c) => c.kind === "expense" && !c.parentId);
  food = exp[0].id;
  fuel = exp[1].id;
  salary = cats.find((c) => c.kind === "income")!.id;
  // January 2025: income 1000, expense 800 (food 500 on a weekday, fuel 300). March: food 120. February: nothing.
  await post("income", 100_000n, "2025-01-05", salary);
  await post("expense", 50_000n, "2025-01-06", food); // Monday
  await post("expense", 30_000n, "2025-01-11", fuel); // Saturday
  await post("expense", 12_000n, "2025-03-10", food);
  await createTransfer(ctx, { fromAccountId: bank, toAccountId: savings, amount: "100", date: "2025-01-20", eventKey: crypto.randomUUID() });
});

describe("pure helpers", () => {
  it("% change and ratio with defined zero and negative baselines (F04, F06)", () => {
    expect(pctChange(10_000n, 12_000n)).toBe("20.00");
    expect(pctChange(0n, 12_000n)).toBeNull();
    expect(pctChange(-100n, 12_000n)).toBeNull();
    expect(ratio(80_000n, 100_000n)).toBe("80.00");
    expect(ratio(80_000n, 0n)).toBeNull();
    expect(monthsInRange("2025-01-15", "2025-03-02")).toEqual(["2025-01", "2025-02", "2025-03"]);
  });
});

describe("M22-F01..F04, F08, F09, F12", () => {
  it("January: income 1000, expense 800, surplus 200, 80%; the savings transfer is not an expense", async () => {
    const r = await analytics(ctx, "2025-01-01", "2025-01-31");
    expect(r).toMatchObject({ income: "1000.00", expense: "800.00", surplus: "200.00", expenseRatio: "80.00", savingsRate: "20.00", months: 1 });
    expect(r.expenseByCategory.map((c) => c.total)).toEqual(["500.00", "300.00"]);
    expect(r.incomeByCategory[0].total).toBe("1000.00");
  });

  it("zero income shows N/A; a month with no activity still has a zero point; averages use the month count", async () => {
    const r = await analytics(ctx, "2025-01-01", "2025-03-31");
    expect(r.monthly.map((m) => [m.month, m.expense])).toEqual([["2025-01", "800.00"], ["2025-02", "0.00"], ["2025-03", "120.00"]]);
    expect(r.expenseMonthlyAverage).toBe("306.67"); // 920 / 3 months
    expect((await analytics(ctx, "2025-03-01", "2025-03-31")).expenseRatio).toBeNull();
  });

  it("waterfall: start 1000, expenses −500 and −300, ends at 200", async () => {
    const r = await analytics(ctx, "2025-01-01", "2025-01-31");
    expect(r.waterfall.map((w) => w.runningTotal)).toEqual(["1000.00", "500.00", "200.00", "200.00"]);
  });

  it("daily average uses an explicit day count; weekday and weekend split", async () => {
    const r = await analytics(ctx, "2025-01-06", "2025-01-12"); // Mon..Sun, 800 spent
    expect(r.daily).toMatchObject({ days: 7, average: "114.29", weekendDays: 2, weekdayDays: 5, weekendAverage: "150.00", weekdayAverage: "100.00" });
  });
});

describe("M22-F05/F06 comparison", () => {
  it("January vs March: category totals in both and the change; zero baseline shows N/A", async () => {
    const c = await comparePeriods(ctx, { from: "2025-01-01", to: "2025-01-31" }, { from: "2025-03-01", to: "2025-03-31" });
    expect(c.expense).toMatchObject({ a: "800.00", b: "120.00", change: "-680.00", changePercent: "-85.00" });
    expect(c.income.changePercent).toBe("-100.00");
    const r = await callRoute(reportGet, `/api/v1/workspaces/${ws}/reports/compare?from=2025-02-01&to=2025-02-28&compareFrom=2025-03-01&compareTo=2025-03-31`, { cookie: owner.cookie, params: { workspaceId: ws, report: "compare" } });
    expect(r.status).toBe(200);
    expect(r.body.data.expense).toMatchObject({ a: "0.00", b: "120.00", change: "120.00", changePercent: null });
  });
});

describe("M22-F07 budget variance", () => {
  it("100 actual against 80 target: +20, +25%, 125%", async () => {
    await createBudget(ctx, { categoryId: food, month: "2025-03", amount: "96" }); // actual food in March = 120
    const v = await budgetVariance(ctx, "2025-03");
    expect(v.rows[0]).toMatchObject({ target: "96.00", actual: "120.00", variance: "24.00", variancePercent: "25.00", utilization: "125.00" });
  });
});

describe("M22-F15 tag report", () => {
  it("tagged and untagged amounts reconcile to the totals", async () => {
    const t = await post("income", 50_000n, "2025-04-02", salary);
    await post("expense", 20_000n, "2025-04-03", food);
    await setTransactionMeta(ctx, t.transactionId, { tags: ["مشروع-أ"] });
    const r = await tagReport(ctx, "2025-04-01", "2025-04-30");
    expect(r.rows.find((x) => x.tag === "مشروع-أ")).toMatchObject({ revenue: "500.00", costs: "0.00" });
    expect(r.rows.find((x) => x.tag === null)).toMatchObject({ costs: "200.00" });
    expect(r.total).toMatchObject({ revenue: "500.00", costs: "200.00", margin: "300.00" });
  });
});

describe("M22-F13 cash flow, F14 net worth history, F16 balance sheet", () => {
  it("opening + operating + investing + financing = closing", async () => {
    const cf = await cashFlowStatement(ctx, "2025-01-01", "2025-01-31");
    expect(cf).toMatchObject({ opening: "0.00", operating: "200.00", investing: "0.00", financing: "0.00", closing: "200.00", reconciles: true });
    // May: borrow 1000 (financing), buy an asset for 300 (investing), spend 100 (operating).
    await createLoan(ctx, { direction: "borrowed", counterparty: "بنك", amount: "1000", currency: "AED", termMonths: 10, startDate: "2025-05-01", cashAccountId: bank });
    const a = await createAsset(ctx, { kind: "stock", name: "سهم", investmentAccountId: null });
    await recordTrade(ctx, a.id, { kind: "buy", date: "2025-05-02", units: "3", price: "100", accountId: bank });
    await post("expense", 10_000n, "2025-05-03", food);
    const may = await cashFlowStatement(ctx, "2025-05-01", "2025-05-31");
    expect(may).toMatchObject({ financing: "1000.00", investing: "-300.00", operating: "-100.00", netChange: "600.00", reconciles: true });
    expect(Number(may.closing) - Number(may.opening)).toBe(600);
  });

  it("net worth history has one point per month end", async () => {
    const h = await netWorthHistory(ctx, "2025-01-01", "2025-05-31");
    expect(h.points.map((p) => p.date)).toEqual(["2025-01-31", "2025-02-28", "2025-03-31", "2025-04-30", "2025-05-31"]);
    expect(h.points[0].netWorth).toBe("200.00");
    expect(h.points[1].netWorth).toBe("200.00");
  });

  it("balance sheet comparison: change = closing − opening and both dates balance", async () => {
    const b = await balanceSheetComparison(ctx, "2025-01-31", "2025-05-31");
    expect(b.balanced).toBe(true);
    expect(Number(b.liabilities.change)).toBe(Number(b.liabilities.b) - Number(b.liabilities.a));
    expect(b.liabilities.change).toBe("1000.00");
  });
});

describe("M22-F17 export, F18 saved views", () => {
  it("CSV carries scope, period, currency and basis; amounts match the report", async () => {
    const res = await reportGet(new Request(`${TEST_BASE_URL}/api/v1/workspaces/${ws}/reports/export?from=2025-01-01&to=2025-01-31`, { headers: { cookie: owner.cookie, origin: TEST_BASE_URL } }), { params: Promise.resolve({ workspaceId: ws, report: "export" }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    const text = await res.text();
    expect(text).toContain("currency,AED");
    expect(text).toContain("period,2025-01-01 to 2025-01-31");
    expect(text).toContain("total_expense,800.00");
    expect(text).toContain("expense_ratio_percent,80.00");
  });

  it("a saved view stores filters only and is private to its user", async () => {
    const s = await callRoute(viewsPost, `/api/v1/workspaces/${ws}/report-views`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { name: "يناير", params: { from: "2025-01-01", to: "2025-01-31", evil: "x" } } });
    expect(s.status).toBe(201);
    expect(s.body.data.params).toEqual({ from: "2025-01-01", to: "2025-01-31" });
    const dup = await callRoute(viewsPost, `/api/v1/workspaces/${ws}/report-views`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { name: "يناير", params: {} } });
    expect(dup.status).toBe(409);
    const l = await callRoute(viewsGet, `/api/v1/workspaces/${ws}/report-views`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect(l.body.data).toHaveLength(1);
    const other = await createVerifiedUser("reports-other");
    const d = await callRoute(viewDelete, `/api/v1/workspaces/${ws}/report-views/${s.body.data.id}`, { method: "DELETE", cookie: other.cookie, params: { workspaceId: ws, viewId: s.body.data.id } });
    expect([403, 404]).toContain(d.status);
    void and;
  });
});
