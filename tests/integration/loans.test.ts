import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as loanGet, POST as loanPost } from "@/app/api/v1/workspaces/[workspaceId]/loans/[loanId]/route";
import { GET as metricsGet } from "@/app/api/v1/workspaces/[workspaceId]/loans/metrics/route";
import { POST as payoffPost } from "@/app/api/v1/workspaces/[workspaceId]/loans/payoff/route";
import { GET as loansGet, POST as loansPost } from "@/app/api/v1/workspaces/[workspaceId]/loans/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { auditEvents, notificationLog, notificationPrefs } from "@/server/db/schema";
import { listAccounts, periodSummary, voidTransaction } from "@/server/services/ledger";
import { addMonths, amortize, createLoan, getLoan, recordLoanPayment, simulatePayoff, writeOffLoan } from "@/server/services/loans";
import { runNotifications, saveNotificationPrefs } from "@/server/services/notifications";
import { createAccount } from "@/server/services/ledger";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let today: string;
let bank: string;

const balance = async (id: string) => (await listAccounts(ctx)).find((a) => a.id === id)!.balanceMinor;

afterAll(async () => {
  await getDb().delete(notificationLog).where(eq(notificationLog.userId, owner.id));
  await getDb().delete(notificationPrefs).where(eq(notificationPrefs.userId, owner.id));
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("loans-owner");
  stranger = await createVerifiedUser("loans-stranger");
  const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Loans owner" }, settings)).id;
  await createPersonalWorkspace({ userId: stranger.id, displayName: "S" }, settings);
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  today = todayIn("Asia/Dubai");
  bank = (await createAccount(ctx, { name: "حساب جاري قروض", kind: "bank_current", currency: "AED", openingBalance: "10000" })).id;
});

describe("M15-F01/F02 registers: no income, no expense", () => {
  it("borrowing 5000 raises cash and the liability, not income", async () => {
    const before = await periodSummary(ctx, today, today);
    const res = await callRoute(loansPost, `/api/v1/workspaces/${ws}/loans`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws },
      body: { direction: "borrowed", counterparty: "أخي سالم", amount: "5000", currency: "AED", termMonths: 10, startDate: today, cashAccountId: bank },
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ direction: "borrowed", outstanding: "5000.00", state: "active" });
    expect(await balance(bank)).toBe(1_500_000n);
    const after = await periodSummary(ctx, today, today);
    expect(after.incomeMinor).toBe(before.incomeMinor);
    expect(after.expenseMinor).toBe(before.expenseMinor);
  });

  it("lending 500 creates a receivable and a cash outflow, not an expense; a write-off is a loss, not cash", async () => {
    const before = await periodSummary(ctx, today, today);
    const l = await createLoan(ctx, { direction: "lent", counterparty: "صديق", amount: "500", currency: "AED", termMonths: 5, startDate: today, cashAccountId: bank });
    expect(l.outstanding).toBe("500.00");
    expect(await balance(bank)).toBe(1_450_000n);
    expect((await periodSummary(ctx, today, today)).expenseMinor).toBe(before.expenseMinor);

    const w = await writeOffLoan(ctx, l.id, { date: today, amount: "300", reason: "تعذّر التحصيل" });
    expect(w.outstanding).toBe("200.00");
    expect(w.writtenOff).toBe("300.00");
    expect(await balance(bank)).toBe(1_450_000n); // no cash receipt
    const s = await periodSummary(ctx, today, today);
    expect(s.expenseMinor - before.expenseMinor).toBe(30_000n);
    expect(s.expenseByCategory.some((c) => c.nameAr === "ديون معدومة")).toBe(true);
    const audit = await getDb().select().from(auditEvents).where(and(eq(auditEvents.tenantId, ws), eq(auditEvents.action, "loan.written_off")));
    expect(audit).toHaveLength(1);
  });

  it("a stranger cannot read or act on the loans", async () => {
    const list = await callRoute(loansGet, `/api/v1/workspaces/${ws}/loans`, { cookie: stranger.cookie, params: { workspaceId: ws } });
    expect([403, 404]).toContain(list.status);
  });
});

describe("M15-F03/F04/F05/F09 schedule, split, extra and history", () => {
  it("a zero-interest 1200 over 12 gives 100 principal a month", async () => {
    const rows = amortize(120_000n, 0, Array.from({ length: 12 }, (_, i) => ({ no: i + 1, dueDate: addMonths("2027-01-31", i) })));
    expect(rows.map((r) => r.principalMinor)).toEqual(Array(12).fill(10_000n));
    expect(rows[1].dueDate).toBe("2027-02-28");
    const l = await createLoan(ctx, { direction: "borrowed", counterparty: "صفر فائدة", amount: "1200", currency: "AED", termMonths: 12, startDate: today, cashAccountId: bank });
    expect(l.installments.map((i) => i.payment)).toEqual(Array(12).fill("100.00"));
  });

  it("110 = 100 principal + 10 interest lowers the liability by 100 and adds 10 of expense; extra 200 lowers principal by 200", async () => {
    const l = await createLoan(ctx, { direction: "borrowed", counterparty: "بنك تجريبي", amount: "1000", currency: "AED", annualRate: "12", termMonths: 10, startDate: today, cashAccountId: bank });
    expect(l.installments[0]).toMatchObject({ interest: "10.00" }); // 1% a month on 1000
    const before = await periodSummary(ctx, today, today);
    const bankBefore = await balance(bank);
    const res = await callRoute(loanPost, `/api/v1/workspaces/${ws}/loans/${l.id}`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws, loanId: l.id },
      body: { action: "pay", date: today, installmentNo: 1, principal: "100", interest: "10" },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.outstanding).toBe("900.00");
    expect(res.body.data.installments[0]).toMatchObject({ state: "paid", payment: "110.00" });
    expect(bankBefore! - (await balance(bank))!).toBe(11_000n);
    const after = await periodSummary(ctx, today, today);
    expect(after.expenseMinor - before.expenseMinor).toBe(1_000n);
    expect(after.expenseByCategory.find((c) => c.nameAr === "فوائد القروض")?.totalMinor).toBe(1_000n);

    const x = await recordLoanPayment(ctx, l.id, { date: today, amount: "200" });
    expect(x.outstanding).toBe("700.00");
    expect(x.installments[0]).toMatchObject({ state: "paid", payment: "110.00" }); // posted payment unchanged
    const remaining = x.installments.filter((i) => i.state !== "paid").reduce((a, i) => a + i.principalMinor, 0n);
    expect(remaining).toBe(70_000n);

    // History reconciles to the outstanding principal (ledger balance).
    expect(x.history.map((h) => h.kind)).toEqual(["start", "installment", "extra"]);
    expect(x.history.at(-1)!.balanceAfterMinor).toBe(x.outstandingMinor);

    const dup = await callRoute(loanPost, `/api/v1/workspaces/${ws}/loans/${l.id}`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws, loanId: l.id }, body: { action: "pay", date: today, installmentNo: 1 },
    });
    expect(dup.status).toBe(409);
    const tooMuch = await callRoute(loanPost, `/api/v1/workspaces/${ws}/loans/${l.id}`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws, loanId: l.id }, body: { action: "pay", date: today, amount: "5000" },
    });
    expect(tooMuch.status).toBe(400);
  });

  it("voiding a repayment puts the installment back to unpaid and the principal back", async () => {
    const l = await createLoan(ctx, { direction: "borrowed", counterparty: "للإلغاء", amount: "300", currency: "AED", termMonths: 3, startDate: today, cashAccountId: bank });
    const p = await recordLoanPayment(ctx, l.id, { date: today, installmentNo: 1 });
    expect(p.outstanding).toBe("200.00");
    await voidTransaction(ctx, p.history.at(-1)!.transactionId!, "خطأ إدخال");
    const v = await getLoan(ctx, l.id);
    expect(v.outstanding).toBe("300.00");
    expect(v.installments[0].state).not.toBe("paid");
  });
});

describe("M15-F07/F08 reminders and aging", () => {
  it("a past-due unpaid installment is overdue and flagged after 30 days", async () => {
    const start = addMonths(today, -3);
    const l = await createLoan(ctx, { direction: "lent", counterparty: "متأخر", amount: "600", currency: "AED", termMonths: 6, startDate: start, cashAccountId: bank });
    expect(l.installments.slice(0, 2).map((i) => i.state)).toEqual(["overdue", "overdue"]);
    expect(l.overdueCount).toBeGreaterThanOrEqual(2);
    expect(l.risk).toBe("late_30");
    const got = await callRoute(loanGet, `/api/v1/workspaces/${ws}/loans/${l.id}`, { cookie: owner.cookie, params: { workspaceId: ws, loanId: l.id } });
    expect(got.body.data.risk).toBe("late_30");
  });

  it("an unpaid installment is reminded once; paying it suppresses the reminder", async () => {
    const due = addDays(today, 1);
    const unpaid = await createLoan(ctx, { direction: "borrowed", counterparty: "تذكير", amount: "400", currency: "AED", termMonths: 4, startDate: today, firstDueDate: due, cashAccountId: bank });
    const paid = await createLoan(ctx, { direction: "borrowed", counterparty: "مدفوع", amount: "400", currency: "AED", termMonths: 4, startDate: today, firstDueDate: due, cashAccountId: bank });
    await recordLoanPayment(ctx, paid.id, { date: today, installmentNo: 1 });
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "off", channel: "push", billReminders: true, billDaysBefore: 2 });
    await runNotifications();
    await runNotifications(); // repeated tick
    const logs = await getDb().select().from(notificationLog).where(and(eq(notificationLog.userId, owner.id), like(notificationLog.dedupeKey, "loan:%")));
    expect(logs.filter((r) => r.dedupeKey.includes(unpaid.id))).toHaveLength(1);
    expect(logs.filter((r) => r.dedupeKey.includes(paid.id))).toHaveLength(0);
    expect(logs[0].kind).toBe("loan_reminder");
  });
});

describe("M15-F06/F11 payoff comparison and debt burden", () => {
  it("snowball and highest-rate-first share starting balances and show dates and interest", () => {
    const debts = [
      { id: "a", name: "صغير", balanceMinor: 100_000n, rateBp: 500, minMinor: 10_000n },
      { id: "b", name: "غالي", balanceMinor: 500_000n, rateBp: 2400, minMinor: 20_000n },
    ];
    const snow = simulatePayoff(debts, 60_000n, "snowball", "2027-01-01");
    const aval = simulatePayoff(debts, 60_000n, "avalanche", "2027-01-01");
    expect(snow.order[0].loanId).toBe("a");
    const month = (r: typeof snow, id: string) => r.order.find((o) => o.loanId === id)!.month;
    expect(month(snow, "a")).toBeLessThan(month(aval, "a")); // snowball clears the small balance first
    expect(month(aval, "b")).toBeLessThanOrEqual(month(snow, "b"));
    expect(aval.interestMinor).toBeLessThan(snow.interestMinor); // highest rate first pays less interest
    expect(snow.payoffDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("the API compares both plans and refuses a budget below the minimums", async () => {
    const low = await callRoute(payoffPost, `/api/v1/workspaces/${ws}/loans/payoff`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { monthlyBudget: "1" } });
    expect(low.status).toBe(400);
    const res = await callRoute(payoffPost, `/api/v1/workspaces/${ws}/loans/payoff`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { monthlyBudget: "3000" } });
    expect(res.status).toBe(200);
    expect(res.body.data.plans.map((p: { strategy: string }) => p.strategy)).toEqual(["snowball", "avalanche"]);
    for (const p of res.body.data.plans) expect(p).toHaveProperty("totalInterest");
    expect(res.body.data.assumptions.length).toBeGreaterThan(0);
  });

  it("zero income gives N/A, not an infinite ratio", async () => {
    const res = await callRoute(metricsGet, `/api/v1/workspaces/${ws}/loans/metrics`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ averageMonthlyIncome: "0.00", paymentToIncome: null, debtToAnnualIncome: null });
    expect(res.body.data.formulas.paymentToIncome).toContain("÷");
  });
});
