import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as cardPost } from "@/app/api/v1/workspaces/[workspaceId]/cards/[accountId]/route";
import { GET as cardsGet, POST as cardsPost } from "@/app/api/v1/workspaces/[workspaceId]/cards/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { cardProfiles, categories, notificationLog, notificationPrefs } from "@/server/db/schema";
import { addCardCharge, addCashback, addPoints, addStatement, cardsSummary, createCard, getCard, payCard, statementStatus } from "@/server/services/cards";
import { createAccount, listAccounts, periodSummary, postCapturedTransaction } from "@/server/services/ledger";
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
let food: string;

const bal = async (id: string) => (await listAccounts(ctx)).find((a) => a.id === id)!.balanceMinor!;
const cashTotal = async () => (await listAccounts(ctx)).filter((a) => !a.isLiability).reduce((s, a) => s + a.balanceMinor!, 0n);
const spend = (accountId: string, amount: bigint, date = today) =>
  getDb().transaction((tx) =>
    postCapturedTransaction(tx, ctx, { id: crypto.randomUUID(), kind: "expense", amountMinor: amount, currency: "AED", occurredOn: date, categoryId: food, financialAccountId: accountId, description: "شراء بالبطاقة", fxRate: null, channel: "manual" }),
  );

afterAll(async () => {
  await getDb().delete(notificationLog).where(eq(notificationLog.userId, owner.id));
  await getDb().delete(notificationPrefs).where(eq(notificationPrefs.userId, owner.id));
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("cards-owner");
  stranger = await createVerifiedUser("cards-stranger");
  const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Cards owner" }, settings)).id;
  await createPersonalWorkspace({ userId: stranger.id, displayName: "S" }, settings);
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  today = todayIn("Asia/Dubai");
  bank = (await createAccount(ctx, { name: "حساب بطاقات", kind: "bank_current", currency: "AED", openingBalance: "5000" })).id;
  const [c] = await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, ws), eq(categories.kind, "expense")));
  food = c.id;
});

describe("M17-F01/F02/F04/F05 card account, limit, purchases, repayments", () => {
  it("an opening card balance is a liability and does not inflate cash; only the last four digits are stored", async () => {
    const cash = await cashTotal();
    const res = await callRoute(cardsPost, `/api/v1/workspaces/${ws}/cards`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws },
      body: { name: "بطاقة تجريبية", currency: "AED", openingBalance: "3000", issuer: "بنك تجريبي", last4: "4111 1111 1111 1234", limit: "10000" },
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ outstanding: "3000.00", limit: "10000.00", available: "7000.00", utilization: "30.00", masked: "•••• 1234" });
    expect(await cashTotal()).toBe(cash);
    const [p] = await getDb().select().from(cardProfiles).where(eq(cardProfiles.accountId, res.body.data.id));
    expect(p.last4).toBe("1234");
  });

  it("a 200 purchase raises the card by 200 and leaves the bank alone; repaying 200 is not a second expense", async () => {
    const card = await createCard(ctx, { name: "بطاقة مشتريات", currency: "AED", limit: "2000" });
    const bankBefore = await bal(bank);
    const before = await periodSummary(ctx, today, today);
    await spend(card.id, 20_000n);
    expect((await getCard(ctx, card.id)).outstanding).toBe("200.00");
    expect(await bal(bank)).toBe(bankBefore);
    await payCard(ctx, card.id, { fromAccountId: bank, amount: "200", date: today });
    expect((await getCard(ctx, card.id)).outstanding).toBe("0.00");
    expect(bankBefore - (await bal(bank))).toBe(20_000n);
    expect((await periodSummary(ctx, today, today)).expenseMinor - before.expenseMinor).toBe(20_000n);
  });

  it("a stranger cannot see the cards", async () => {
    const r = await callRoute(cardsGet, `/api/v1/workspaces/${ws}/cards`, { cookie: stranger.cookie, params: { workspaceId: ws } });
    expect([403, 404]).toContain(r.status);
  });
});

describe("M17-F03/F06/F07/F09 statements, payments, charges, reminders", () => {
  it("statement due is separate from current spending; partial 100 against minimum 150 leaves 50", async () => {
    const card = await createCard(ctx, { name: "بطاقة كشف", currency: "AED", limit: "5000", dueDays: 20 });
    const close = addDays(today, -5);
    await spend(card.id, 80_000n, addDays(today, -10));
    await addStatement(ctx, card.id, { closeDate: close, statementBalance: "800", minimumDue: "150" });
    await spend(card.id, 5_000n); // after the statement closed
    const res = await callRoute(cardPost, `/api/v1/workspaces/${ws}/cards/${card.id}`, {
      method: "POST", cookie: owner.cookie, params: { workspaceId: ws, accountId: card.id }, body: { action: "pay", fromAccountId: bank, amount: "100", date: today },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.statement).toMatchObject({ statementBalance: "800.00", dueDate: addDays(close, 20), paid: "100.00", minimumRemaining: "50.00", fullRemaining: "700.00", status: "due" });
    expect(res.body.data.currentSpending).toBe("50.00");
    expect(res.body.data.outstanding).toBe("750.00");
  });

  it("a 25 interest charge raises the card balance and expense by 25", async () => {
    const card = await createCard(ctx, { name: "بطاقة فوائد", currency: "AED" });
    const before = await periodSummary(ctx, today, today);
    const v = await addCardCharge(ctx, card.id, { kind: "interest", amount: "25", date: today });
    expect(v.outstanding).toBe("25.00");
    const after = await periodSummary(ctx, today, today);
    expect(after.expenseMinor - before.expenseMinor).toBe(2_500n);
    expect(after.expenseByCategory.some((c) => c.nameAr === "فوائد البطاقة")).toBe(true);
  });

  it("statement status: paid in full / minimum met / overdue", () => {
    const s = { statementBalanceMinor: 1000n, minimumDueMinor: 100n, dueDate: "2026-12-01" };
    expect(statementStatus(s, 1000n, "2026-12-10")).toBe("paid_full");
    expect(statementStatus(s, 100n, "2026-12-10")).toBe("minimum_met");
    expect(statementStatus(s, 50n, "2026-12-10")).toBe("overdue");
    expect(statementStatus(s, 50n, "2026-11-30")).toBe("due");
  });

  it("a satisfied statement stops its payment reminder", async () => {
    const open = await createCard(ctx, { name: "تذكير مفتوح", currency: "AED" });
    const paid = await createCard(ctx, { name: "تذكير مسدد", currency: "AED" });
    for (const c of [open, paid]) {
      await spend(c.id, 30_000n, addDays(today, -3));
      await addStatement(ctx, c.id, { closeDate: addDays(today, -2), dueDate: addDays(today, 1), statementBalance: "300", minimumDue: "30" });
    }
    await payCard(ctx, paid.id, { fromAccountId: bank, amount: "300", date: today });
    expect((await getCard(ctx, paid.id)).statement!.status).toBe("paid_full");
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "off", channel: "push", billReminders: true, billDaysBefore: 2 });
    await runNotifications();
    await runNotifications();
    const logs = await getDb().select().from(notificationLog).where(and(eq(notificationLog.userId, owner.id), like(notificationLog.dedupeKey, "card:%")));
    const openStmt = (await getCard(ctx, open.id)).statement!.id;
    const paidStmt = (await getCard(ctx, paid.id)).statement!.id;
    expect(logs.filter((l) => l.dedupeKey.endsWith(openStmt))).toHaveLength(1);
    expect(logs.filter((l) => l.dedupeKey.endsWith(paidStmt))).toHaveLength(0);
  });
});

describe("M17-F08/F10 utilization and rewards", () => {
  it("used 500 of 2000 = 25%; unknown limit = N/A and is left out of the overall figure", async () => {
    const known = await createCard(ctx, { name: "نسبة معروفة", currency: "AED", limit: "2000" });
    await spend(known.id, 50_000n);
    const unknown = await createCard(ctx, { name: "بدون حد", currency: "AED" });
    await spend(unknown.id, 10_000n);
    expect((await getCard(ctx, known.id)).utilization).toBe("25.00");
    const u = await getCard(ctx, unknown.id);
    expect(u.utilization).toBeNull();
    expect(u.available).toBeNull();
    const s = await cardsSummary(ctx);
    expect(s.overall.excluded).toContain("بدون حد");
  });

  it("points never change money; cashback follows the chosen classification", async () => {
    const card = await createCard(ctx, { name: "بطاقة مكافآت", currency: "AED" });
    await spend(card.id, 50_000n);
    const accountsBefore = (await listAccounts(ctx)).map((a) => a.balanceMinor);
    const p = await addPoints(ctx, card.id, { points: 1200, date: today });
    expect(p.points).toBe(1200);
    expect((await listAccounts(ctx)).map((a) => a.balanceMinor)).toEqual(accountsBefore);

    const before = await periodSummary(ctx, today, today);
    const c1 = await addCashback(ctx, card.id, { amount: "20", date: today, classification: "income" });
    expect(c1).toMatchObject({ cashback: "20.00", outstanding: "480.00" });
    const mid = await periodSummary(ctx, today, today);
    expect(mid.incomeMinor - before.incomeMinor).toBe(2_000n);
    await addCashback(ctx, card.id, { amount: "10", date: today, classification: "spending_reduction", categoryId: food });
    const after = await periodSummary(ctx, today, today);
    expect(after.incomeMinor).toBe(mid.incomeMinor);
    expect(mid.expenseMinor - after.expenseMinor).toBe(1_000n);
  });
});
