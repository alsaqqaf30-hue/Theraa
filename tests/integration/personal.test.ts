import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PATCH as categoryPatch } from "@/app/api/v1/workspaces/[workspaceId]/categories/[categoryId]/route";
import { POST as repayPost } from "@/app/api/v1/workspaces/[workspaceId]/personal/receivables/[receivableId]/route";
import { POST as receivablePost } from "@/app/api/v1/workspaces/[workspaceId]/personal/receivables/route";
import { POST as recipientPost } from "@/app/api/v1/workspaces/[workspaceId]/personal/recipients/route";
import { GET as personalGet } from "@/app/api/v1/workspaces/[workspaceId]/personal/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories } from "@/server/db/schema";
import { postDraft, saveDrafts } from "@/server/services/capture";
import { createAccount, listAccounts, voidTransaction } from "@/server/services/ledger";
import {
  assignRecipient, createRecipient, familySupport, giving, healthSnapshot, listReceivables, personalSummary, recordPaidOnBehalf, recordRepayment, setGivingTarget, updateCategory,
} from "@/server/services/personal";
import { analytics } from "@/server/services/reports";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { and, eq } from "drizzle-orm";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let bank: string;

const catId = async (key: string) => (await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, ws), eq(categories.systemKey, key))))[0].id;
async function post(kind: "income" | "expense", key: string, amount: string, date: string) {
  const [d] = await saveDrafts(ctx, "manual", [{ kind, amount, currency: "AED", date, categoryId: await catId(key), financialAccountId: bank, description: `pf ${key} ${amount}` }], `pf-${randomUUID()}`);
  return (await postDraft(ctx, d.id)).transactionId!;
}
const bankBalance = async () => (await listAccounts(ctx)).find((a) => a.id === bank)!.balanceMinor!;

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("pf-owner");
  stranger = await createVerifiedUser("pf-stranger");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Personal owner" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  bank = (await createAccount(ctx, { name: "بنك شخصي", kind: "bank_current", currency: "AED", openingBalance: "20000", openingDate: "2025-12-31" })).id;
});

describe("M02-F03 income sources", () => {
  it("salary and side-project earnings show under separate sources", async () => {
    await post("income", "salary", "12000", "2026-01-25");
    await post("income", "project_income", "3000", "2026-01-28");
    const s = await personalSummary(ctx, "2026-01-01", "2026-01-31");
    expect(s.income).toBe("15000.00");
    const by = Object.fromEntries(s.sources.map((x) => [x.nameEn, x.total]));
    expect(by).toEqual({ Salary: "12000.00", "Project income": "3000.00" });
    expect(s.sources[0].share).toBe("80.00");
  });
});

describe("M02-F05 essential / discretionary / unclassified", () => {
  it("the three totals add up to the expense total shown in reports", async () => {
    await post("expense", "groceries", "800", "2026-01-05");
    await post("expense", "dining", "300", "2026-01-06");
    await post("expense", "uncategorized_expense", "50", "2026-01-07");
    await post("expense", "transport_taxi", "40", "2026-01-08"); // sub-category marked discretionary
    const s = await personalSummary(ctx, "2026-01-01", "2026-01-31");
    expect(s.spending.essential).toBe("800.00");
    expect(s.spending.discretionary).toBe("340.00");
    expect(s.spending.unclassified).toBe("50.00");
    expect(s.spending.sumsToTotal).toBe(true);
    expect(s.expense).toBe((await analytics(ctx, "2026-01-01", "2026-01-31")).expense);
  });

  it("the flag is configurable: marking a category moves its spending", async () => {
    await updateCategory(ctx, await catId("uncategorized_expense"), { spendingClass: "discretionary" });
    const s = await personalSummary(ctx, "2026-01-01", "2026-01-31");
    expect(s.spending.discretionary).toBe("390.00");
    expect(s.spending.unclassified).toBe("0.00");
    await updateCategory(ctx, await catId("uncategorized_expense"), { spendingClass: null });
  });
});

describe("M02-F02 rename keeps links", () => {
  it("renaming a category keeps its transactions under it", async () => {
    const id = await catId("dining");
    const r = await callRoute(categoryPatch, `/api/v1/workspaces/${ws}/categories/${id}`, { method: "PATCH", cookie: owner.cookie, params: { workspaceId: ws, categoryId: id }, body: { nameAr: "مطاعم ومقاهي", nameEn: "Restaurants and cafes" } });
    expect(r.status).toBe(200);
    const cat = (await analytics(ctx, "2026-01-01", "2026-01-31")).expenseByCategory.find((c) => c.categoryId === id)!;
    expect(cat.nameEn).toBe("Restaurants and cafes");
    expect(cat.total).toBe("300.00");
    const denied = await callRoute(categoryPatch, `/api/v1/workspaces/${ws}/categories/${id}`, { method: "PATCH", cookie: stranger.cookie, params: { workspaceId: ws, categoryId: id }, body: { nameEn: "x" } });
    expect(denied.status).toBe(404);
  });
});

describe("M02-F04 family support", () => {
  it("two recipients can be filtered independently; no contact details are needed", async () => {
    const mother = await createRecipient(ctx, { name: "الوالدة", relation: "أم" });
    const r = await callRoute(recipientPost, `/api/v1/workspaces/${ws}/personal/recipients`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { name: "الأخ" } });
    expect(r.status).toBe(201);
    const brother = (r.body as { data: { id: string } }).data;
    const t1 = await post("expense", "family_support", "1500", "2026-02-01");
    const t2 = await post("expense", "family_support", "500", "2026-02-03");
    const t3 = await post("expense", "education", "700", "2026-02-04");
    await assignRecipient(ctx, t1, mother.id);
    await assignRecipient(ctx, t2, brother.id);
    await assignRecipient(ctx, t3, brother.id);
    const all = await familySupport(ctx, "2026-02-01", "2026-02-28");
    expect(all.total).toBe("2700.00");
    const onlyMother = await familySupport(ctx, "2026-02-01", "2026-02-28", [mother.id]);
    expect(onlyMother.rows.map((x) => [x.name, x.total])).toEqual([["الوالدة", "1500.00"]]);
    expect(onlyMother.total).toBe("1500.00");
    const q = await callRoute(personalGet, `/api/v1/workspaces/${ws}/personal`, { cookie: owner.cookie, params: { workspaceId: ws }, query: `?report=family&from=2026-02-01&to=2026-02-28&recipients=${brother.id}` });
    expect((q.body as { data: { total: string } }).data.total).toBe("1200.00");
    await assignRecipient(ctx, t3, null);
    expect((await familySupport(ctx, "2026-02-01", "2026-02-28", [brother.id])).total).toBe("500.00");
    const income = await post("income", "other_income", "10", "2026-02-05");
    await expect(assignRecipient(ctx, income, mother.id)).rejects.toMatchObject({ status: 400 });
  });
});

describe("M02-F07 paid on behalf", () => {
  it("a repayment reduces the receivable without recording income; over-repayment is refused", async () => {
    const before = await bankBalance();
    const r = await callRoute(receivablePost, `/api/v1/workspaces/${ws}/personal/receivables`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { person: "زميل العمل", accountId: bank, amount: "400", date: "2026-03-02", description: "تذكرة طيران" } });
    expect(r.status).toBe(201);
    const id = (r.body as { data: { id: string } }).data.id;
    expect(before - (await bankBalance())).toBe(40000n);
    const a = await analytics(ctx, "2026-03-01", "2026-03-31");
    expect(a.expense).toBe("0.00");
    const p = await callRoute(repayPost, `/api/v1/workspaces/${ws}/personal/receivables/${id}`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, receivableId: id }, body: { accountId: bank, amount: "150", date: "2026-03-10" } });
    expect(p.status).toBe(200);
    expect((p.body as { data: { outstanding: string } }).data.outstanding).toBe("250.00");
    await expect(recordRepayment(ctx, id, { accountId: bank, amount: "300", date: "2026-03-11" })).rejects.toMatchObject({ status: 400 });
    await recordRepayment(ctx, id, { accountId: bank, amount: "250", date: "2026-03-12" });
    const list = await listReceivables(ctx);
    expect(list.items.find((x) => x.id === id)).toMatchObject({ repaid: "400.00", outstanding: "0.00", open: false });
    expect(list.outstanding).toBe("0.00");
    expect(await bankBalance()).toBe(before);
    const after = await analytics(ctx, "2026-03-01", "2026-03-31");
    expect(after.income).toBe("0.00");
    expect(after.expense).toBe("0.00");
    await expect(recordRepayment(ctx, id, { accountId: bank, amount: "1", date: "2026-03-13" })).rejects.toMatchObject({ status: 409 });
  });

  it("is personal-only", async () => {
    const b = (await createBusinessWorkspace({ userId: owner.id, displayName: "Owner" }, { legalName: "PF Synthetic LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" })).id;
    const bctx = (await resolveWorkspaceAccess(owner.id, b))!;
    await expect(recordPaidOnBehalf(bctx, { person: "x", accountId: bank, amount: "1", date: "2026-03-01" })).rejects.toMatchObject({ status: 409 });
  });
});

describe("M02-F08 giving", () => {
  it("a donation counts in spending and in the giving target", async () => {
    await setGivingTarget(ctx, { year: 2026, amount: "2000" });
    const t = await post("expense", "charity", "500", "2026-04-01");
    const g = await giving(ctx, 2026);
    expect(g).toMatchObject({ given: "500.00", target: "2000.00", progress: "25.00", remaining: "1500.00" });
    expect((await analytics(ctx, "2026-04-01", "2026-04-30")).expense).toBe("500.00");
    // A voided donation drops out.
    await voidTransaction(ctx, t, "test");
    expect((await giving(ctx, 2026)).given).toBe("0.00");
    await post("expense", "charity", "500", "2026-04-02");
    await setGivingTarget(ctx, { year: 2026, amount: null });
    expect((await giving(ctx, 2026)).progress).toBeNull();
  });
});

describe("M02-F10 health snapshot", () => {
  it("emergency coverage is N/A without an expense baseline", async () => {
    const h = await healthSnapshot(ctx, "2026-01-10"); // previous 3 months (Oct–Dec 2025) have no spending
    expect(h.baselineMonthlyExpense).toBeNull();
    expect(h.emergencyMonths).toBeNull();
    expect(h.debtBurden).toBeNull();
  });

  it("uses the documented formulas", async () => {
    const h = await healthSnapshot(ctx, "2026-05-15"); // window Feb–Apr 2026
    expect(h.window).toEqual({ from: "2026-02-01", to: "2026-04-30", previousFrom: "2025-11-01" });
    expect(h.recentExpense).toBe("3200.00"); // 2700 family/education + 500 charity
    expect(h.baselineMonthlyExpense).toBe("1066.67");
    const cash = Number(h.cash);
    expect(Number(h.emergencyMonths)).toBeCloseTo(Math.round((cash / 1066.67) * 10) / 10, 1);
    expect(h.averageMonthlyIncome).toBe("3.33"); // 10 other income ÷ 3
    expect(h.debtBurden).toBe("0.00");
    expect(h.previousExpense).toBe("1190.00"); // Nov–Jan: January spending
    expect(h.spendingTrend).toBe("168.91");
  });
});
