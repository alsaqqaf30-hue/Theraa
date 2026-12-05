import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as listRoute, POST as createRoute } from "@/app/api/v1/workspaces/[workspaceId]/budgets/route";
import { PATCH as patchRoute } from "@/app/api/v1/workspaces/[workspaceId]/budgets/[budgetId]/route";
import { closeDb, getDb } from "@/server/db/client";
import { auditEvents, categories, categoryBudgets, exchangeRateSnapshots, journalEntries } from "@/server/db/schema";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { postSyntheticExpense } from "../helpers/synthetic-ledger";
import { createVerifiedUser, type TestUser } from "../helpers/users";

afterAll(closeDb);

let owner: TestUser;
let stranger: TestUser;
let personal: string;
let business: string;
let home: string; // "البيت" in personal
let homeChild: string; // subcategory of البيت
let businessHome: string; // same name in the business workspace
let incomeCat: string;
const MONTH = "2026-11";

const base = (ws: string) => `/api/v1/workspaces/${ws}/budgets`;
const list = (u: TestUser, ws: string, month = MONTH) =>
  callRoute(listRoute, base(ws), { cookie: u.cookie, params: { workspaceId: ws }, query: `?month=${month}` });
const create = (u: TestUser, ws: string, body: unknown) =>
  callRoute(createRoute, base(ws), { method: "POST", cookie: u.cookie, params: { workspaceId: ws }, body });
const patch = (u: TestUser, ws: string, id: string, body: unknown) =>
  callRoute(patchRoute, `${base(ws)}/${id}`, { method: "PATCH", cookie: u.cookie, params: { workspaceId: ws, budgetId: id }, body });

async function addCategory(tenantId: string, nameAr: string, nameEn: string, kind: "expense" | "income" = "expense", parentId: string | null = null) {
  const [c] = await getDb().insert(categories).values({ tenantId, nameAr, nameEn, kind, parentId }).returning({ id: categories.id });
  return c.id;
}

const spend = (tenantId: string, categoryId: string, amountMinor: bigint, extra: Partial<Parameters<typeof postSyntheticExpense>[0]> = {}) =>
  postSyntheticExpense({ tenantId, userId: owner.id, categoryId, amountMinor, date: "2026-11-10", ...extra });

beforeAll(async () => {
  owner = await createVerifiedUser("budget-owner");
  stranger = await createVerifiedUser("budget-stranger");
  personal = (await createPersonalWorkspace({ userId: owner.id, displayName: "Budget owner" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  business = (
    await createBusinessWorkspace(
      { userId: owner.id, displayName: "Budget owner" },
      { legalName: "Synthetic Budget LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" },
    )
  ).id;
  await createPersonalWorkspace({ userId: stranger.id, displayName: "Stranger" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 });
  home = await addCategory(personal, "البيت", "Home");
  homeChild = await addCategory(personal, "صيانة البيت", "Home repairs", "expense", home);
  businessHome = await addCategory(business, "البيت", "Home");
  incomeCat = await addCategory(personal, "دخل تجريبي", "Synthetic income", "income");
});

describe("M12-F01 / M12-F08 monthly category budget", () => {
  let budgetId: string;
  let version: number;

  it("creates a 3,000 AED budget for البيت and shows 0 spent before any posting", async () => {
    const res = await create(owner, personal, { categoryId: home, month: MONTH, amount: "3000" });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ budgetMinor: "300000", spentMinor: "0", remainingMinor: "300000", currency: "AED", month: MONTH });
    budgetId = res.body.data.id;
    version = res.body.data.version;
  });

  it("posted 180 + 320 → spent 500, remaining 2,500", async () => {
    await spend(personal, home, 18000n);
    await spend(personal, home, 32000n);
    const res = await list(owner, personal);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ budgetMinor: "300000", spentMinor: "50000", remainingMinor: "250000", overByMinor: "0", state: "within" });
  });

  it("drafts, pending, void, transfers, other months, other workspaces, income lines and reversals do not change it", async () => {
    await spend(personal, home, 99900n, { status: "draft" });
    await spend(personal, home, 11100n, { status: "pending" });
    await spend(personal, home, 22200n, { status: "void" });
    await spend(personal, home, 33300n, { kind: "transfer" });
    await spend(personal, home, 44400n, { date: "2026-10-31" });
    await spend(personal, home, 55500n, { date: "2026-12-01" });
    await spend(business, businessHome, 66600n);
    // A posted entry that was later reversed nets out (both legs excluded).
    const r = await spend(personal, home, 77700n);
    await getDb().update(journalEntries).set({ status: "reversed" }).where(eq(journalEntries.id, r.journalEntryId));
    const res = await list(owner, personal);
    expect(res.body.data[0]).toMatchObject({ spentMinor: "50000", remainingMinor: "250000" });
    // The business workspace has no budget, and its spend stays there.
    expect((await list(owner, business)).body.data).toEqual([]);
  });

  it("reconciled transactions (posted and matched) still count; subcategories roll up to the parent", async () => {
    await spend(personal, home, 1000n, { status: "reconciled" });
    await spend(personal, homeChild, 2000n);
    const res = await list(owner, personal);
    expect(res.body.data[0]).toMatchObject({ spentMinor: "53000", remainingMinor: "247000" });
  });

  it("foreign-currency spend uses the stored base-currency amount, not a new rate", async () => {
    const [snap] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "USD", quoteCurrency: "AED", rate: "3.6725", effectiveAt: new Date("2026-11-05T00:00:00Z"), source: "manual", tenantId: personal })
      .returning({ id: exchangeRateSnapshots.id });
    await spend(personal, home, 10000n, { currency: "USD", functionalMinor: 36725n, fxSnapshotId: snap.id });
    const res = await list(owner, personal);
    expect(res.body.data[0].spentMinor).toBe(String(53000n + 36725n));
  });

  it("refunds credited to the category reduce spend", async () => {
    await spend(personal, home, 36725n, { kind: "refund", credit: true });
    expect((await list(owner, personal)).body.data[0].spentMinor).toBe("53000");
  });

  it("edits the amount with optimistic locking and shows the overage instead of zero", async () => {
    const res = await patch(owner, personal, budgetId, { version, amount: "400" });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ budgetMinor: "40000", spentMinor: "53000", remainingMinor: "0", overByMinor: "13000", state: "over", percentUsed: 132 });
    const stale = await patch(owner, personal, budgetId, { version, amount: "3000" });
    expect(stale.status).toBe(409);
    const back = await patch(owner, personal, budgetId, { version: res.body.data.version, amount: "3,000.00" });
    expect(back.body.data).toMatchObject({ budgetMinor: "300000", remainingMinor: "247000" });
    const audits = await getDb().select().from(auditEvents).where(and(eq(auditEvents.entityId, budgetId)));
    expect(audits.map((a) => a.action).sort()).toEqual(["budget.created", "budget.updated", "budget.updated"]);
  });

  it("persists in the database (survives reload)", async () => {
    const [row] = await getDb().select().from(categoryBudgets).where(eq(categoryBudgets.id, budgetId));
    expect(row).toMatchObject({ amountMinor: 300000n, currency: "AED", month: "2026-11-01", tenantId: personal });
  });

  it("rejects a duplicate for the same category and month, and allows another month", async () => {
    expect((await create(owner, personal, { categoryId: home, month: MONTH, amount: "10" })).status).toBe(409);
    const dec = await create(owner, personal, { categoryId: home, month: "2026-12", amount: "١٠٠٫٥٠" });
    expect(dec.status).toBe(201);
    expect(dec.body.data).toMatchObject({ budgetMinor: "10050", spentMinor: "55500", overByMinor: "45450", state: "over" });
  });

  it("validates amount, month and category", async () => {
    for (const amount of ["0", "-5", "abc", "1.234", "100000000001"]) {
      expect((await create(owner, personal, { categoryId: home, month: "2027-01", amount })).status, amount).toBe(400);
    }
    expect((await create(owner, personal, { categoryId: home, month: "2027-13", amount: "1" })).status).toBe(400);
    expect((await create(owner, personal, { categoryId: home, month: "2027-01", amount: 5 })).status).toBe(400);
    expect((await create(owner, personal, { categoryId: incomeCat, month: "2027-01", amount: "1" })).status).toBe(400);
    // A category from another workspace cannot be used, even by its owner.
    expect((await create(owner, personal, { categoryId: businessHome, month: "2027-01", amount: "1" })).status).toBe(400);
  });

  it("tenant isolation: a non-member gets 404 for list, create and edit", async () => {
    expect((await list(stranger, personal)).status).toBe(404);
    expect((await create(stranger, personal, { categoryId: home, month: "2027-02", amount: "1" })).status).toBe(404);
    expect((await patch(stranger, personal, budgetId, { version: 99, amount: "1" })).status).toBe(404);
    // Editing a budget id through another workspace the user owns is also 404.
    expect((await patch(owner, business, budgetId, { version: 99, amount: "1" })).status).toBe(404);
  });

  it("the database refuses a budget in a non-base currency or on an income category", async () => {
    await expect(
      getDb().insert(categoryBudgets).values({ tenantId: personal, categoryId: home, month: "2030-01-01", amountMinor: 1n, currency: "USD" }),
    ).rejects.toSatisfy((e: unknown) => String((e as { cause?: { message?: string } }).cause?.message ?? e).includes("base currency"));
    await expect(
      getDb().insert(categoryBudgets).values({ tenantId: personal, categoryId: incomeCat, month: "2030-01-01", amountMinor: 1n, currency: "AED" }),
    ).rejects.toSatisfy((e: unknown) => String((e as { cause?: { message?: string } }).cause?.message ?? e).includes("expense categories"));
  });
});
