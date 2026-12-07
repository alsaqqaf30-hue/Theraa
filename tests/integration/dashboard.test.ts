import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as prefsGet, PUT as prefsPut } from "@/app/api/v1/workspaces/[workspaceId]/dashboard/prefs/route";
import { GET as dashGet } from "@/app/api/v1/workspaces/[workspaceId]/dashboard/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories } from "@/server/db/schema";
import { createBudget } from "@/server/services/budgets";
import { postDraft, saveDrafts } from "@/server/services/capture";
import { createCommitment, matchOccurrence } from "@/server/services/commitments";
import { dashboard, presetRange, resolveRange } from "@/server/services/dashboard";
import { createAccount } from "@/server/services/ledger";
import { createTransfer, searchTransactions } from "@/server/services/ledger-ops";
import { createLoan } from "@/server/services/loans";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };
let owner: TestUser;
let other: TestUser;
let ws: string;
let ws2: string;
let ctx: WorkspaceContext;
let ctx2: WorkspaceContext;
let today: string;
let bank: string;
let saving: string;
let groceries: string;
let rent: string;
let salary: string;
let bank2: string;
let cash2: string;
let food2: string;

const cat = async (tenantId: string, nameAr: string, nameEn: string, kind: "income" | "expense") =>
  (await getDb().insert(categories).values({ tenantId, nameAr, nameEn, kind }).returning({ id: categories.id }))[0].id;

async function post(c: WorkspaceContext, kind: "income" | "expense", categoryId: string, accountId: string, amount: string, date: string) {
  const [d] = await saveDrafts(c, "manual", [{ kind, amount, currency: "AED", date, categoryId, financialAccountId: accountId, description: `dash ${kind} ${amount}` }], `dash-${randomUUID()}`);
  return (await postDraft(c, d.id)).transactionId!;
}
const api = (u: TestUser, w: string, query: string) => callRoute(dashGet, `/api/v1/workspaces/${w}/dashboard`, { cookie: u.cookie, params: { workspaceId: w }, query });

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("dash-owner");
  other = await createVerifiedUser("dash-other");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Dash" }, settings)).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  await createPersonalWorkspace({ userId: other.id, displayName: "Other" }, settings);
  today = todayIn("Asia/Dubai");
  bank = (await createAccount(ctx, { name: "بنك اللوحة", kind: "bank_current", currency: "AED", openingBalance: "5000" })).id;
  saving = (await createAccount(ctx, { name: "ادخار اللوحة", kind: "bank_savings", currency: "AED" })).id;
  groceries = await cat(ws, "بقالة اللوحة", "Dash groceries", "expense");
  rent = await cat(ws, "إيجار اللوحة", "Dash rent", "expense");
  salary = await cat(ws, "راتب اللوحة", "Dash salary", "income");
  // Income 1000 (+ 100 borrowed, not income), expenses 600 (+ 50 transfer, not expense).
  await post(ctx, "income", salary, bank, "500", today);
  await post(ctx, "income", salary, bank, "500", today);
  await createLoan(ctx, { direction: "borrowed", counterparty: "قرض اللوحة", amount: "100", currency: "AED", termMonths: 2, startDate: today, firstDueDate: addDays(today, 5), cashAccountId: bank });
  await post(ctx, "expense", groceries, bank, "120", today);
  await post(ctx, "expense", rent, bank, "480", today);
  await createTransfer(ctx, { fromAccountId: bank, toAccountId: saving, amount: "50", date: today, eventKey: randomUUID() });

  const owner2 = await createVerifiedUser("dash-owner2");
  ws2 = (await createPersonalWorkspace({ userId: owner2.id, displayName: "Dash two" }, settings)).id;
  ctx2 = (await resolveWorkspaceAccess(owner2.id, ws2))!;
  bank2 = (await createAccount(ctx2, { name: "بنك ٢", kind: "bank_current", currency: "AED", openingBalance: "2000" })).id;
  cash2 = (await createAccount(ctx2, { name: "كاش ٢", kind: "cash_wallet", currency: "AED", openingBalance: "1000" })).id;
  food2 = await cat(ws2, "طعام ٢", "Food two", "expense");
});

describe("M01-F02/F03 periods", () => {
  it("YTD runs from 1 January to the as-of date; other presets are the whole period", () => {
    expect(presetRange("ytd", "2026-08-15", null)).toEqual({ from: "2026-01-01", to: "2026-08-15" });
    expect(presetRange("today", "2026-08-15", null)).toEqual({ from: "2026-08-15", to: "2026-08-15" });
    expect(presetRange("week", "2026-08-15", null)).toEqual({ from: "2026-08-10", to: "2026-08-16" });
    expect(presetRange("month", "2026-02-10", null)).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(presetRange("quarter", "2026-08-15", null)).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    expect(presetRange("year", "2026-08-15", null)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(presetRange("all", "2026-08-15", "2024-03-02")).toEqual({ from: "2024-03-02", to: "2026-08-15" });
  });

  it("rejects an inverted or half-given custom range", () => {
    expect(() => resolveRange({ from: "2026-05-02", to: "2026-05-01" }, today, null)).toThrow();
    expect(() => resolveRange({ from: "2026-05-02" }, today, null)).toThrow();
    expect(() => resolveRange({ from: "2026-02-30", to: "2026-03-01" }, today, null)).toThrow();
  });

  it("a transaction on either boundary of a custom range is included", async () => {
    const from = addDays(today, -40);
    const to = addDays(today, -35);
    await post(ctx2, "expense", food2, cash2, "10", from);
    await post(ctx2, "expense", food2, cash2, "20", to);
    await post(ctx2, "expense", food2, cash2, "40", addDays(to, 1));
    await post(ctx2, "expense", food2, cash2, "80", addDays(from, -1));
    expect((await dashboard(ctx2, { from, to })).summary.expense).toBe("30.00");
  });
});

describe("M01-F04/F05/F06 summary", () => {
  it("income 1000 (borrowing excluded), expenses 600 (transfer excluded): savings 400, 60%, 40%", async () => {
    const d = await dashboard(ctx, { preset: "month" });
    expect(d.summary).toMatchObject({ income: "1000.00", expense: "600.00", savings: "400.00", expenseRatio: "60.00", savingsRate: "40.00" });
  });

  it("zero income shows N/A rates", async () => {
    const d = await dashboard(ctx2, { from: addDays(today, -40), to: addDays(today, -35) });
    expect(d.summary.income).toBe("0.00");
    expect(d.summary.expenseRatio).toBeNull();
    expect(d.summary.savingsRate).toBeNull();
  });
});

describe("M01-F07 cash", () => {
  it("cleared 2000 with a pending 100 draft shows 2000 cleared and 1900 projected", async () => {
    await saveDrafts(ctx2, "manual", [{ kind: "expense", amount: "100", currency: "AED", date: today, categoryId: food2, financialAccountId: bank2, description: "pending" }], `dash-p-${randomUUID()}`);
    const row = (await dashboard(ctx2, {})).cash.accounts.find((a) => a.id === bank2)!;
    expect(row).toMatchObject({ cleared: "2000.00", pending: "-100.00", projected: "1900.00" });
  });
});

describe("M01-F08 upcoming", () => {
  it("a bill due in seven days appears once and disappears when settled", async () => {
    const due = addDays(today, 7);
    const c = await createCommitment(ctx2, { kind: "expense", name: "فاتورة اللوحة", amount: "75", currency: "AED", frequency: "monthly", startDate: due });
    let rows = (await dashboard(ctx2, {})).upcoming.filter((u) => u.id === c.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ date: due, amount: "75.00", overdue: false });
    const txn = await post(ctx2, "expense", food2, cash2, "75", today);
    await matchOccurrence(ctx2, c.id, due, txn);
    rows = (await dashboard(ctx2, {})).upcoming.filter((u) => u.id === c.id);
    expect(rows).toHaveLength(0);
  });

  it("a borrowed loan instalment shows as an upcoming outflow", async () => {
    const d = await dashboard(ctx, {});
    expect(d.upcoming.some((u) => u.source === "loan")).toBe(true);
  });
});

describe("M01-F09/F10 trend and categories", () => {
  it("a one-month view still plots six monthly buckets, empty months included", async () => {
    const d = await dashboard(ctx, { preset: "month" });
    expect(d.trend).toHaveLength(6);
    expect(d.trend[5].month).toBe(today.slice(0, 7));
    expect(d.trend[5].expense).toBe("600.00");
    expect(d.trend[0].expense).toBe("0.00");
  });

  it("category share, total and the drill-down lists the same transactions", async () => {
    const d = await dashboard(ctx, { preset: "month" });
    const g = d.categories.find((c) => c.categoryId === groceries)!;
    expect(g).toMatchObject({ total: "120.00", share: "20.00", count: 1 });
    const list = await searchTransactions(ctx, { categoryId: groceries, from: d.range.from, to: d.range.to });
    expect(list.items).toHaveLength(1);
  });
});

describe("M01-F11 budgets", () => {
  it("budget 500 and actual 600 shows 100 over target", async () => {
    const extra = await cat(ws2, "تسوق ٢", "Shopping two", "expense");
    await createBudget(ctx2, { categoryId: extra, month: today.slice(0, 7), amount: "500" });
    await post(ctx2, "expense", extra, cash2, "600", today);
    const b = (await dashboard(ctx2, { preset: "month" })).budgets!.find((x) => x.categoryId === extra)!;
    expect(b).toMatchObject({ budget: "500.00", actual: "600.00", variance: "100.00", over: true });
  });
});

describe("M01-F12 layout and privacy", () => {
  it("order, hidden widgets and masking persist per user; bad widgets are refused", async () => {
    const put = (u: TestUser, w: string, body: unknown) => callRoute(prefsPut, `/api/v1/workspaces/${w}/dashboard/prefs`, { method: "PUT", cookie: u.cookie, params: { workspaceId: w }, body });
    const r = await put(owner, ws, { order: ["cash", "summary", "trend", "upcoming", "categories", "budgets"], hidden: ["trend"], mask: true });
    expect(r.status).toBe(200);
    const again = await callRoute(prefsGet, `/api/v1/workspaces/${ws}/dashboard/prefs`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect(again.body.data).toEqual({ order: ["cash", "summary", "trend", "upcoming", "categories", "budgets"], hidden: ["trend"], mask: true });
    expect((await dashboard(ctx, {})).prefs.mask).toBe(true);
    expect((await put(owner, ws, { hidden: ["nope"] })).status).toBe(400);
    expect((await put(owner, ws, { order: ["cash", "cash"] })).status).toBe(400);
    expect((await put(other, ws, { mask: false })).status).toBeGreaterThanOrEqual(403);
    await put(owner, ws, { mask: false, hidden: [] });
  });
});

describe("dashboard API", () => {
  it("validates the range and keeps other users out", async () => {
    expect((await api(owner, ws, "?preset=ytd")).status).toBe(200);
    expect((await api(owner, ws, "?from=2026-05-02&to=2026-05-01")).status).toBe(400);
    expect((await api(owner, ws, "?preset=decade")).status).toBe(400);
    expect((await api(other, ws, "")).status).toBeGreaterThanOrEqual(403);
  });
});
