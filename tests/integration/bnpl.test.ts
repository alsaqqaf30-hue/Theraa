import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as planPost } from "@/app/api/v1/workspaces/[workspaceId]/installments/[planId]/route";
import { GET as exposureGet } from "@/app/api/v1/workspaces/[workspaceId]/installments/exposure/route";
import { GET as plansGet, POST as plansPost } from "@/app/api/v1/workspaces/[workspaceId]/installments/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { bnplInstallments, categories, notificationLog, notificationPrefs } from "@/server/db/schema";
import { bnplDueBetween, createPlan, getPlan, payInstallment, recordLateFee, settleEarly } from "@/server/services/bnpl";
import { calendarRange } from "@/server/services/calendar";
import { createAccount, listAccounts, periodSummary, voidTransaction } from "@/server/services/ledger";
import { runNotifications, saveNotificationPrefs } from "@/server/services/notifications";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let today: string;
let bank: string;
let shopping: string;

const balance = async (id: string) => (await listAccounts(ctx)).find((a) => a.id === id)!.balanceMinor!;

afterAll(async () => {
  await getDb().delete(notificationLog).where(eq(notificationLog.userId, owner.id));
  await getDb().delete(notificationPrefs).where(eq(notificationPrefs.userId, owner.id));
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("bnpl-owner");
  stranger = await createVerifiedUser("bnpl-stranger");
  const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "BNPL owner" }, settings)).id;
  await createPersonalWorkspace({ userId: stranger.id, displayName: "S" }, settings);
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  today = todayIn("Asia/Dubai");
  bank = (await createAccount(ctx, { name: "حساب تقسيط", kind: "bank_current", currency: "AED", openingBalance: "5000" })).id;
  const [c] = await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, ws), eq(categories.kind, "expense")));
  shopping = c.id;
});

describe("M16-F01/F02/F03 plan, one-time expense, matching", () => {
  it("a four-installment 400 plan: four obligations, expense 400 once, never 800", async () => {
    const before = await periodSummary(ctx, today, addDays(today, 200));
    const res = await callRoute(plansPost, `/api/v1/workspaces/${ws}/installments`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws },
      body: { provider: "تابي", merchant: "متجر تجريبي", purchaseDate: today, price: "400", currency: "AED", categoryId: shopping, cashAccountId: bank, count: 4 },
    });
    expect(res.status).toBe(201);
    const plan = res.body.data;
    expect(plan.installments).toHaveLength(4);
    expect(plan.installments.map((i: { amount: string }) => i.amount)).toEqual(["100.00", "100.00", "100.00", "100.00"]);
    expect(plan.outstanding).toBe("400.00");
    for (const no of [1, 2, 3, 4]) await payInstallment(ctx, plan.id, { no, date: today });
    const after = await periodSummary(ctx, today, addDays(today, 200));
    expect(after.expenseMinor - before.expenseMinor).toBe(40_000n);
    const v = await getPlan(ctx, plan.id);
    expect(v).toMatchObject({ outstanding: "0.00", state: "paid_off" });
    expect(await balance(bank)).toBe(460_000n);
  });

  it("matching one 100 installment reduces outstanding by 100 only once", async () => {
    const p = await createPlan(ctx, { provider: "تمارا", merchant: "إلكترونيات", purchaseDate: today, price: "300", currency: "AED", categoryId: shopping, cashAccountId: bank, count: 3 });
    const a = await payInstallment(ctx, p.id, { no: 1, date: today });
    expect(a.outstanding).toBe("200.00");
    const again = await callRoute(planPost, `/api/v1/workspaces/${ws}/installments/${p.id}`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws, planId: p.id }, body: { action: "pay", no: 1, date: today },
    });
    expect(again.status).toBe(409);
    expect((await getPlan(ctx, p.id)).outstanding).toBe("200.00");
  });

  it("voiding an installment payment makes it unpaid again", async () => {
    const p = await createPlan(ctx, { provider: "تابي", merchant: "للإلغاء", purchaseDate: today, price: "200", currency: "AED", categoryId: shopping, cashAccountId: bank, count: 2 });
    await payInstallment(ctx, p.id, { no: 1, date: today });
    const rows = await callRoute(plansGet, `/api/v1/workspaces/${ws}/installments`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect(rows.status).toBe(200);
    const [inst] = await getDb().select().from(bnplInstallments).where(and(eq(bnplInstallments.planId, p.id), eq(bnplInstallments.no, 1)));
    await voidTransaction(ctx, inst.paymentTransactionId!, "خطأ");
    const v = await getPlan(ctx, p.id);
    expect(v.outstanding).toBe("200.00");
    expect(v.installments[0].state).not.toBe("paid");
  });

  it("a stranger cannot see the plans", async () => {
    const r = await callRoute(plansGet, `/api/v1/workspaces/${ws}/installments`, { cookie: stranger.cookie, params: { workspaceId: ws } });
    expect([403, 404]).toContain(r.status);
  });
});

describe("M16-F04/F06/F07 custom schedule, late fee, early settlement", () => {
  it("custom schedule with down payment must reconcile to the financed amount; fees stay separate", async () => {
    const bad = await callRoute(plansPost, `/api/v1/workspaces/${ws}/installments`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws },
      body: { provider: "متجر", merchant: "أثاث", purchaseDate: today, price: "1000", downPayment: "250", currency: "AED", categoryId: shopping, cashAccountId: bank,
        schedule: [{ dueDate: addDays(today, 30), amount: "500" }, { dueDate: addDays(today, 60), amount: "200" }] },
    });
    expect(bad.status).toBe(400);
    const bankBefore = await balance(bank);
    const p = await createPlan(ctx, {
      provider: "متجر", merchant: "أثاث", purchaseDate: today, price: "1000", downPayment: "250", currency: "AED", categoryId: shopping, cashAccountId: bank,
      schedule: [{ dueDate: addDays(today, 30), amount: "500", fee: "15" }, { dueDate: addDays(today, 75), amount: "250" }],
    });
    expect(p).toMatchObject({ financed: "750.00", outstanding: "750.00", fees: "15.00" });
    expect(bankBefore - (await balance(bank))).toBe(25_000n); // only the down payment left the bank
    const before = await periodSummary(ctx, today, today);
    const paid = await payInstallment(ctx, p.id, { no: 1, date: today });
    expect(paid.outstanding).toBe("250.00"); // the fee did not reduce principal
    expect((await periodSummary(ctx, today, today)).expenseMinor - before.expenseMinor).toBe(1_500n);
  });

  it("a 10 late fee is an expense, not a principal reduction", async () => {
    const p = await createPlan(ctx, { provider: "تمارا", merchant: "ملابس", purchaseDate: today, price: "200", currency: "AED", categoryId: shopping, cashAccountId: bank, count: 2 });
    const before = await periodSummary(ctx, today, today);
    const v = await recordLateFee(ctx, p.id, { date: today, amount: "10", installmentNo: 1 });
    expect(v).toMatchObject({ outstanding: "200.00", lateFees: "10.00" });
    const s = await periodSummary(ctx, today, today);
    expect(s.expenseMinor - before.expenseMinor).toBe(1_000n);
    expect(s.expenseByCategory.some((c) => c.nameAr === "رسوم تأخير")).toBe(true);
  });

  it("early settlement needs provider confirmation, then closes every unpaid installment", async () => {
    const p = await createPlan(ctx, { provider: "تابي", merchant: "جوال", purchaseDate: today, price: "600", currency: "AED", categoryId: shopping, cashAccountId: bank, count: 3 });
    await payInstallment(ctx, p.id, { no: 1, date: today });
    const noConfirm = await callRoute(planPost, `/api/v1/workspaces/${ws}/installments/${p.id}`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws, planId: p.id }, body: { action: "settle", date: today, providerConfirmed: false },
    });
    expect(noConfirm.status).toBe(400);
    expect((await getPlan(ctx, p.id)).outstanding).toBe("400.00");
    const bankBefore = await balance(bank);
    const s = await settleEarly(ctx, p.id, { date: today, providerConfirmed: true });
    expect(s).toMatchObject({ outstanding: "0.00", state: "settled_early" });
    expect(s.installments.slice(1).every((i) => i.state === "settled")).toBe(true);
    expect(bankBefore - (await balance(bank))).toBe(40_000n);
  });
});

describe("M16-F05/F08 timeline, calendar, exposure and reminders", () => {
  it("the next installment appears once in the timeline and once in the calendar; exposure matches unpaid schedules", async () => {
    const due = addDays(today, 1);
    const p = await createPlan(ctx, { provider: "تابي", merchant: "مرة واحدة", purchaseDate: today, price: "120", currency: "AED", categoryId: shopping, cashAccountId: bank, count: 2, firstDueDate: due });
    const timeline = (await bnplDueBetween(ctx, today, due)).filter((d) => d.planId === p.id);
    expect(timeline).toHaveLength(1);
    const cal = await calendarRange(ctx, today, due);
    const dues = cal.days.flatMap((d) => d.dues).filter((d) => d.id === p.id);
    expect(dues).toHaveLength(1);
    expect(dues[0]).toMatchObject({ source: "bnpl", no: 1, amount: "60.00" });

    const res = await callRoute(exposureGet, `/api/v1/workspaces/${ws}/installments/exposure`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect(res.status).toBe(200);
    const all = await bnplDueBetween(ctx, "2000-01-01", "2100-01-01");
    // Outstanding = sum of unpaid principal across providers.
    const unpaidPrincipal = (await Promise.all([...new Set(all.map((d) => d.planId))].map((id) => getPlan(ctx, id)))).reduce((a, x) => a + x.outstandingMinor, 0n);
    expect(BigInt(res.body.data.outstandingMinor)).toBe(unpaidPrincipal);
    const byProvider = res.body.data.byProvider.reduce((a: bigint, x: { outstandingMinor: string }) => a + BigInt(x.outstandingMinor), 0n);
    expect(byProvider).toBe(unpaidPrincipal);
  });

  it("an unpaid installment is reminded once; a paid one is not", async () => {
    const due = addDays(today, 1);
    const unpaid = await createPlan(ctx, { provider: "تمارا", merchant: "تذكير", purchaseDate: today, price: "100", currency: "AED", categoryId: shopping, cashAccountId: bank, count: 1, firstDueDate: due });
    const paid = await createPlan(ctx, { provider: "تمارا", merchant: "مدفوع", purchaseDate: today, price: "100", currency: "AED", categoryId: shopping, cashAccountId: bank, count: 1, firstDueDate: due });
    await payInstallment(ctx, paid.id, { no: 1, date: today });
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "off", channel: "push", billReminders: true, billDaysBefore: 2 });
    await runNotifications();
    await runNotifications();
    const logs = await getDb().select().from(notificationLog).where(and(eq(notificationLog.userId, owner.id), like(notificationLog.dedupeKey, "bnpl:%")));
    expect(logs.filter((l) => l.dedupeKey.includes(unpaid.id))).toHaveLength(1);
    expect(logs.filter((l) => l.dedupeKey.includes(paid.id))).toHaveLength(0);
  });
});
