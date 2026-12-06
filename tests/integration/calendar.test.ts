import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as calGet } from "@/app/api/v1/workspaces/[workspaceId]/calendar/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories } from "@/server/db/schema";
import { calendarDay, calendarRange, monthRange, weekRange } from "@/server/services/calendar";
import { postDraft, saveDrafts } from "@/server/services/capture";
import { createCommitment, matchOccurrence } from "@/server/services/commitments";
import { createAccount } from "@/server/services/ledger";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { postSyntheticExpense } from "../helpers/synthetic-ledger";
import { createVerifiedUser, type TestUser } from "../helpers/users";

afterAll(closeDb);

let owner: TestUser;
let stranger: TestUser;
let personal: string;
let business: string;
let ctx: WorkspaceContext;
let bctx: WorkspaceContext;
let food: string;
let bizCat: string;
let cash: string;
let bank: string;
let day: string;

const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };

async function post(c: WorkspaceContext, categoryId: string, accountId: string, amount: string, date: string, description: string) {
  const [d] = await saveDrafts(c, "manual", [{ kind: "expense", amount, currency: "AED", date, categoryId, financialAccountId: accountId, description }], `cal-${description}-${Date.now()}`);
  return (await postDraft(c, d.id)).transactionId!;
}

beforeAll(async () => {
  owner = await createVerifiedUser("cal-owner");
  stranger = await createVerifiedUser("cal-stranger");
  personal = (await createPersonalWorkspace({ userId: owner.id, displayName: "Cal owner" }, settings)).id;
  business = (await createBusinessWorkspace({ userId: owner.id, displayName: "Cal owner" }, { ...settings, legalName: "Synthetic Cal LLC", countryCode: "AE" })).id;
  await createPersonalWorkspace({ userId: stranger.id, displayName: "S" }, settings);
  ctx = (await resolveWorkspaceAccess(owner.id, personal))!;
  bctx = (await resolveWorkspaceAccess(owner.id, business))!;
  food = (await getDb().insert(categories).values({ tenantId: personal, nameAr: "مطاعم تقويم", nameEn: "Cal food", kind: "expense" }).returning({ id: categories.id }))[0].id;
  bizCat = (await getDb().insert(categories).values({ tenantId: business, nameAr: "مصاريف تشغيل", nameEn: "Cal ops", kind: "expense" }).returning({ id: categories.id }))[0].id;
  cash = (await createAccount(ctx, { name: "كاش تقويم", kind: "cash_wallet", currency: "AED", openingBalance: "1000" })).id;
  bank = (await createAccount(ctx, { name: "بنك تقويم", kind: "bank_current", currency: "AED", openingBalance: "1000" })).id;
  day = addDays(todayIn("Asia/Dubai"), -2);
});

describe("M13-F01 / F03 month view and day drill-down", () => {
  it("a day with two expenses shows their summed total, and the day list reconciles to it", async () => {
    await post(ctx, food, cash, "30", day, "cal lunch");
    await post(ctx, food, bank, "45.50", day, "cal dinner");
    await postSyntheticExpense({ tenantId: personal, userId: owner.id, categoryId: food, amountMinor: 99900n, date: day, status: "draft" }); // drafts are not money
    const { from, to } = monthRange(day.slice(0, 7));
    const cal = await calendarRange(ctx, from, to);
    const d = cal.days.find((x) => x.date === day)!;
    expect(d.expenseMinor).toBe(7550n);
    expect(d.count).toBe(2);
    const items = await calendarDay(ctx, day);
    expect(items.reduce((s, x) => s + x.amountMinor, 0n)).toBe(d.expenseMinor);
    expect(cal.days).toHaveLength(Number(to.slice(8)));
  });

  it("account filter narrows totals and the day list (M13-F05)", async () => {
    const cal = await calendarRange(ctx, day, day, { accountId: cash });
    expect(cal.days[0].expenseMinor).toBe(3000n);
    expect((await calendarDay(ctx, day, { accountId: cash })).map((x) => x.description)).toEqual(["cal lunch"]);
  });

  it("business calendar excludes personal activity (M13-F05)", async () => {
    await postSyntheticExpense({ tenantId: business, userId: owner.id, categoryId: bizCat, amountMinor: 120000n, date: day });
    expect((await calendarRange(bctx, day, day)).days[0].expenseMinor).toBe(120000n);
    expect((await calendarRange(ctx, day, day)).days[0].expenseMinor).toBe(7550n);
  });
});

describe("M13-F02 week view", () => {
  it("weeks start on Monday and cover 7 local dates", () => {
    expect(weekRange("2026-12-06")).toEqual({ from: "2026-11-30", to: "2026-12-06" }); // Sunday
    expect(weekRange("2026-12-07")).toEqual({ from: "2026-12-07", to: "2026-12-13" }); // Monday
  });
});

describe("M13-F04 due-date calendar", () => {
  it("shows an unpaid bill on its date, and it turns paid once a posted payment is matched; filters by state", async () => {
    const due = addDays(todayIn("Asia/Dubai"), 5);
    const bill = await createCommitment(ctx, { kind: "expense", name: "فاتورة تقويم", amount: "200", currency: "AED", frequency: "monthly", startDate: due });
    let d = (await calendarRange(ctx, due, due)).days[0];
    expect(d.events.map((e) => [e.name, e.state])).toEqual([["فاتورة تقويم", "planned"]]);
    expect(d.expenseMinor).toBe(0n); // planned is not money
    const txn = await post(ctx, food, cash, "200", todayIn("Asia/Dubai"), "cal bill payment");
    await matchOccurrence(ctx, bill.id, due, txn);
    d = (await calendarRange(ctx, due, due)).days[0];
    expect(d.events[0].state).toBe("paid");
    expect((await calendarRange(ctx, due, due, { state: "open" })).days[0].events).toHaveLength(0);
    expect((await calendarRange(ctx, due, due, { show: "money" })).days[0].events).toHaveLength(0);
    expect((await calendarRange(ctx, day, day, { show: "due" })).days[0].expenseMinor).toBe(0n);
  });
});

describe("calendar API", () => {
  it("validates input and keeps other users out", async () => {
    const get = (u: TestUser, ws: string, query: string) => callRoute(calGet, `/api/v1/workspaces/${ws}/calendar`, { cookie: u.cookie, params: { workspaceId: ws }, query });
    const ok = await get(owner, personal, `?month=${day.slice(0, 7)}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.days.find((x: { date: string }) => x.date === day).expenseMinor).toBe("7550");
    expect((await get(owner, personal, "?month=2026-13")).status).toBe(400);
    expect((await get(stranger, personal, "")).status).toBe(404);
  });
});
