import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as forecastGet } from "@/app/api/v1/workspaces/[workspaceId]/forecast/route";
import { PUT as scenarioPut } from "@/app/api/v1/workspaces/[workspaceId]/forecast/scenarios/[scenarioId]/route";
import { POST as scenariosPost } from "@/app/api/v1/workspaces/[workspaceId]/forecast/scenarios/route";
import { GET as snapsGet, POST as snapsPost } from "@/app/api/v1/workspaces/[workspaceId]/forecast/snapshots/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, goals } from "@/server/db/schema";
import { approveBill, createDoc, createParty, issueInvoice, recordPayment, setForecast } from "@/server/services/business";
import { createCommitment } from "@/server/services/commitments";
import { breakEven, buildForecast, getScenario, goalFeasibility, liquidCash, runwayOf } from "@/server/services/forecast";
import { createGoal } from "@/server/services/goals";
import { createAccount, postCapturedTransaction } from "@/server/services/ledger";
import { createBusinessWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let today: string;
let bank: string;
let incomeCat: string;
let expenseCat: string;
let client: string;
let supplier: string;
let n = 0;

const doc = (kind: "invoice" | "bill", amount: string, dueDate: string) =>
  createDoc(ctx, { kind, partyId: kind === "invoice" ? client : supplier, number: `F-${kind}-${++n}`, issueDate: today, dueDate, currency: "AED", lines: [{ description: "x", quantity: "1", unitPrice: amount, categoryId: kind === "invoice" ? incomeCat : expenseCat }] });
const fc = (q: string) => callRoute(forecastGet, `/api/v1/workspaces/${ws}/forecast?${q}`, { cookie: owner.cookie, params: { workspaceId: ws } });

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("forecast-owner");
  ws = (await createBusinessWorkspace({ userId: owner.id, displayName: "Owner" }, { legalName: "Forecast Synthetic LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  today = todayIn("Asia/Dubai");
  bank = (await createAccount(ctx, { name: "بنك", kind: "bank_current", currency: "AED", openingBalance: "1000" })).id;
  const cats = await getDb().select().from(categories).where(eq(categories.tenantId, ws));
  incomeCat = cats.find((c) => c.kind === "income")!.id;
  expenseCat = cats.find((c) => c.kind === "expense")!.id;
  client = (await createParty(ctx, { kind: "client", name: "عميل" })).id;
  supplier = (await createParty(ctx, { kind: "supplier", name: "مورد" })).id;
});

describe("M23-F01/F02/F03 projection, horizons, planned vs posted", () => {
  let billId: string;
  it("1000 opening + 500 receipt − 300 bill = 1200 projected closing", async () => {
    await issueInvoice(ctx, (await doc("invoice", "500", addDays(today, 10))).id);
    billId = (await approveBill(ctx, (await doc("bill", "300", addDays(today, 5))).id)).id;
    const r = await fc("horizon=d30");
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ opening: "1000.00", projectedIn: "500.00", projectedOut: "300.00", closing: "1200.00", step: "day" });
    expect(r.body.data.buckets).toHaveLength(31);
  });

  it("changing the horizon changes the buckets", async () => {
    expect((await fc("horizon=d7")).body.data.buckets).toHaveLength(8);
    const q = (await fc("horizon=d90")).body.data;
    expect(q.step).toBe("week");
    expect(q.buckets.length).toBeGreaterThanOrEqual(13);
    expect((await fc("horizon=m12")).body.data.step).toBe("month");
  });

  it("a paid bill no longer appears as a projected outflow", async () => {
    await recordPayment(ctx, { kind: "bill", accountId: bank, date: today, allocations: [{ docId: billId, amount: "300" }] });
    const f = await buildForecast(ctx, { horizon: "d30" });
    expect(f.items.some((i) => i.source === "bill")).toBe(false);
    expect(f).toMatchObject({ opening: "700.00", closing: "1200.00" });
  });
});

describe("M23-F04 recurring once per cycle", () => {
  it("monthly rent appears once a month", async () => {
    await createCommitment(ctx, { kind: "expense", name: "إيجار المكتب", amount: "100", currency: "AED", frequency: "monthly", startDate: addDays(today, 3) });
    const f = await buildForecast(ctx, { horizon: "d90" });
    const rent = f.items.filter((i) => i.label === "إيجار المكتب");
    expect(rent.length).toBe(3);
    expect(new Set(rent.map((r) => r.date.slice(0, 7))).size).toBe(3);
  });
});

describe("M23-F05..F09, F13 scenarios", () => {
  it("50% confidence on 1000 gives 500 only in the weighted scenario", async () => {
    const inv = await issueInvoice(ctx, (await doc("invoice", "1000", addDays(today, 20))).id);
    await setForecast(ctx, inv.id, { expectedDate: addDays(today, 20), confidence: "medium" });
    const plain = await buildForecast(ctx, { horizon: "d30" });
    const weighted = await buildForecast(ctx, { horizon: "d30", assumptions: { weightReceivables: true, confidencePct: { high: 100, medium: 50, low: 0 } } });
    expect(plain.items.find((i) => i.label.startsWith(inv.number))?.amount).toBe("1000.00");
    expect(weighted.items.find((i) => i.label.startsWith(inv.number))?.amount).toBe("500.00");
    // The earlier 500 invoice (medium by default) is halved too: 500 + 250 less in total.
    expect(plain.projectedInMinor - weighted.projectedInMinor).toBe(75_000n);
  });

  it("a 10% expense increase on 100 projects 110; income growth changes the projection, not history", async () => {
    const nextMonth = addDays(`${today.slice(0, 7)}-28`, 10).slice(0, 7);
    const [y, m] = nextMonth.split("-").map(Number);
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const f = await buildForecast(ctx, { endDate: end, assumptions: { monthlyExpense: "100", expenseChangePct: "10", monthlyIncome: "1000", incomeGrowthPct: "5" } });
    const full = f.items.filter((i) => i.source === "estimate" && i.date === end);
    expect(full.find((i) => i.amountMinor < 0n)?.amount).toBe("-110.00");
    expect(full.find((i) => i.amountMinor > 0n)?.amount).toBe("1050.00"); // one month ahead, +5%
    expect(await liquidCash(ctx, today)).toBe(70_000n);
  });

  it("changing the worst case leaves the base case unchanged", async () => {
    const base = await callRoute(scenariosPost, `/api/v1/workspaces/${ws}/forecast/scenarios`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { name: "أساسي", variant: "base", assumptions: { monthlyExpense: "500" } } });
    const worst = await callRoute(scenariosPost, `/api/v1/workspaces/${ws}/forecast/scenarios`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { name: "أسوأ", variant: "worst", assumptions: { monthlyExpense: "500" } } });
    expect(base.status).toBe(201);
    const upd = await callRoute(scenarioPut, `/api/v1/workspaces/${ws}/forecast/scenarios/${worst.body.data.id}`, { method: "PUT", cookie: owner.cookie, params: { workspaceId: ws, scenarioId: worst.body.data.id }, body: { name: "أسوأ", variant: "worst", assumptions: { monthlyExpense: "900", expenseChangePct: "20" } } });
    expect(upd.status).toBe(200);
    expect((await getScenario(ctx, base.body.data.id)).assumptions).toEqual({ monthlyExpense: "500" });
    const a = await buildForecast(ctx, { horizon: "m12", scenarioId: base.body.data.id });
    const b = await buildForecast(ctx, { horizon: "m12", scenarioId: worst.body.data.id });
    expect(b.closingMinor).toBeLessThan(a.closingMinor);
    expect(a.scenario).toBe("أساسي");
  });

  it("a hypothetical 5000 purchase changes the scenario only and flags the shortfall date and deficit", async () => {
    const cash = await liquidCash(ctx, today);
    const d = addDays(today, 2);
    const f = await buildForecast(ctx, { horizon: "d30", assumptions: { reserve: "0", whatIf: [{ type: "purchase", label: "سيارة افتراضية", date: d, amount: "5000" }] } });
    expect(f.items.find((i) => i.source === "what_if")).toMatchObject({ amount: "-5000.00", status: "what_if" });
    expect(f.shortfall).not.toBeNull();
    expect(f.shortfall!.date).toBe(d);
    expect(Number(f.shortfall!.deficit)).toBeGreaterThan(0);
    expect(await liquidCash(ctx, today)).toBe(cash);
    const loan = await buildForecast(ctx, { horizon: "d90", assumptions: { whatIf: [{ type: "loan", label: "قرض افتراضي", date: today, amount: "1200", months: 12 }] } });
    expect(loan.items.filter((i) => i.label.startsWith("قرض افتراضي")).map((i) => i.amount).slice(0, 2)).toEqual(["1200.00", "-100.00"]);
  });
});

describe("M23-F10/F11/F12", () => {
  it("runway: 10000 / 2000 = 5 months; non-positive burn is N/A", async () => {
    expect(runwayOf(1_000_000n, 200_000n, "AED").months).toBe("5.00");
    expect(runwayOf(1_000_000n, 0n, "AED").months).toBeNull();
    const r = await fc("tool=runway&cash=10000&burn=2000");
    expect(r.body.data).toMatchObject({ months: "5.00", basis: "entered" });
    expect((await fc("tool=runway")).status).toBe(200);
  });

  it("break-even: fixed 1000 at 40% margin = 2500; invalid margin flagged", async () => {
    expect(breakEven("1000", "40", "AED")).toMatchObject({ valid: true, revenue: "2500.00" });
    expect(breakEven("1000", "0", "AED").valid).toBe(false);
    expect(breakEven("1000", "120", "AED").valid).toBe(false);
  });

  it("a smaller contribution delays the expected date without changing the goal", async () => {
    const g = await createGoal(ctx, { kind: "target", name: "احتياطي", currency: "AED", amount: "1200" });
    const fast = await goalFeasibility(ctx, g.id, "200");
    const slow = await goalFeasibility(ctx, g.id, "100");
    expect(slow.planned.expectedDate! > fast.planned.expectedDate!).toBe(true);
    const [row] = await getDb().select().from(goals).where(eq(goals.id, g.id));
    expect(row.targetMinor).toBe(120_000n);
  });
});

describe("M23-F14 accuracy", () => {
  it("a snapshot is compared with actual cash once its date has passed", async () => {
    const s = await callRoute(snapsPost, `/api/v1/workspaces/${ws}/forecast/snapshots`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { endDate: today } });
    expect(s.status).toBe(201);
    const projected = BigInt(s.body.data.projectedClosingMinor);
    // Something unforecast happens today: 200 spent.
    await getDb().transaction((tx) => postCapturedTransaction(tx, ctx, { id: crypto.randomUUID(), kind: "expense", amountMinor: 20_000n, currency: "AED", occurredOn: today, categoryId: expenseCat, financialAccountId: bank, description: "غير متوقع", fxRate: null, channel: "manual" }));
    const acc = await callRoute(snapsGet, `/api/v1/workspaces/${ws}/forecast/snapshots`, { cookie: owner.cookie, params: { workspaceId: ws } });
    const row = acc.body.data.find((x: { id: string }) => x.id === s.body.data.id);
    const actual = await liquidCash(ctx, today);
    expect(row.actual).toBe((Number(actual) / 100).toFixed(2));
    expect(Number(row.difference)).toBeCloseTo(Number(projected - actual) / 100, 2);
    expect(Number(row.difference)).toBeGreaterThanOrEqual(200);
  });
});
