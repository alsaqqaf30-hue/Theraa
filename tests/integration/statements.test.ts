import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as commitPost } from "@/app/api/v1/workspaces/[workspaceId]/statements/[importId]/commit/route";
import { PUT as mappingPut } from "@/app/api/v1/workspaces/[workspaceId]/statements/[importId]/mapping/route";
import { PATCH as rowPatch } from "@/app/api/v1/workspaces/[workspaceId]/statements/[importId]/rows/[rowId]/route";
import { POST as sheetPost } from "@/app/api/v1/workspaces/[workspaceId]/statements/sheet-migration/route";
import { GET as listGet, POST as uploadPost } from "@/app/api/v1/workspaces/[workspaceId]/statements/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, transactionSources, transactions } from "@/server/db/schema";
import { postDraft, saveDrafts } from "@/server/services/capture";
import { createAccount, listAccounts } from "@/server/services/ledger";
import { commitImport, getImport, rollbackImport, setMapping, sheetMigrationCommit, sheetMigrationDryRun, updateRow, uploadStatement } from "@/server/services/statements";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { and, eq, inArray } from "drizzle-orm";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";
import { buildXlsx } from "../helpers/xlsx";

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let bank: string;
let bank2: string;

const b64 = (s: string | Uint8Array) => Buffer.from(s).toString("base64");
const bal = async (id: string) => (await listAccounts(ctx)).find((a) => a.id === id)?.balanceMinor;
const catId = async (key: string) => (await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, ws), eq(categories.systemKey, key))))[0].id;
type View = Awaited<ReturnType<typeof getImport>>;

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("stmt-owner");
  stranger = await createVerifiedUser("stmt-stranger");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Statements" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  bank = (await createAccount(ctx, { kind: "bank_current", name: "جاري", currency: "AED", openingBalance: "1000", openingDate: "2026-01-01" })).id;
  bank2 = (await createAccount(ctx, { kind: "bank_savings", name: "توفير", currency: "AED" })).id;
});

const SEMI = [
  "Date;Description;Debit;Credit;Balance",
  "01/02/2026;Opening balance;;;1000.00",
  "15/02/2026;CARREFOUR MALL;150,00;;850.00",
  "16/02/2026;SALARY;;2000,00;2850.00",
  "Date;Description;Debit;Credit;Balance",
  "17/02/2026;NOON.COM ORDER;99,50;;2750.50",
  ";  DUBAI AE;;;",
  "18/02/2026;Closing balance;;;2750.50",
].join("\n");

describe("M07-F02/F05/F06/F09/F10 CSV import", () => {
  let imp: View;
  it("stages a semicolon CSV with debit/credit columns, skips the repeated header and joins the wrapped line", async () => {
    const r = await callRoute(uploadPost, `/api/v1/workspaces/${ws}/statements`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { fileName: "feb.csv", contentBase64: b64(SEMI), accountId: bank } });
    expect(r.status).toBe(201);
    imp = (r.body as { data: View }).data;
    expect(imp.status).toBe("staged");
    expect(imp.detail).toMatchObject({ delimiter: ";", encoding: "utf-8", layout: "header_detected" });
    expect(imp.rows.map((x) => [x.occurredOn, x.amount, x.description])).toEqual([
      ["2026-02-15", "-150.00", "CARREFOUR MALL"],
      ["2026-02-16", "2000.00", "SALARY"],
      ["2026-02-17", "-99.50", "NOON.COM ORDER DUBAI AE"],
    ]);
    expect(imp.errors).toContain("skipped_repeated_headers:1");
    expect(imp.rows[0].raw).toEqual(["15/02/2026", "CARREFOUR MALL", "150,00", "", "850.00"]);
    expect(imp.balance).toMatchObject({ available: true, opening: "1000.00", closing: "2750.50", ok: true });
    expect(await bal(bank)).toBe(100000n); // nothing posted yet
  });

  it("F09: a 10 difference is explained and blocks reconciliation", async () => {
    const v = await setMapping(ctx, imp.id, { closingBalance: "2760.50" });
    imp = v;
    expect(v.balance).toMatchObject({ ok: false, difference: "10.00" });
    expect((v.balance as { explanation: string }).explanation).toMatch(/difference 10\.00/);
  });

  it("F11/F12: rejected rows stay unposted, approved rows post once; re-commit posts nothing new", async () => {
    const noon = imp.rows[2];
    const p = await callRoute(rowPatch, `/api/v1/workspaces/${ws}/statements/${imp.id}/rows/${noon.id}`, { method: "PATCH", cookie: owner.cookie, params: { workspaceId: ws, importId: imp.id, rowId: noon.id }, body: { status: "rejected" } });
    expect(p.status).toBe(200);
    await updateRow(ctx, imp.id, imp.rows[0].id, { categoryId: await catId("groceries") });
    const c = await callRoute(commitPost, `/api/v1/workspaces/${ws}/statements/${imp.id}/commit`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, importId: imp.id }, body: { reconcile: true } });
    expect(c.status).toBe(200);
    const out = (c.body as { data: { posted: number; reconciliation: { done: boolean; reason: string }; import: View } }).data;
    expect(out.posted).toBe(2);
    expect(out.reconciliation.done).toBe(false);
    expect(out.reconciliation.reason).toMatch(/difference/);
    expect(out.import.counts).toMatchObject({ posted: 2, rejected: 1 });
    expect(await bal(bank)).toBe(100000n - 15000n + 200000n);
    const posted = out.import.rows.filter((r) => r.transactionId).map((r) => r.transactionId!);
    const src = await getDb().select({ t: transactionSources.sourceType }).from(transactions).innerJoin(transactionSources, eq(transactionSources.id, transactions.sourceId)).where(inArray(transactions.id, posted));
    expect(src.every((s) => s.t === "import_file")).toBe(true);
    await expect(commitImport(ctx, imp.id)).rejects.toThrow(/No approved rows/);
    expect(await bal(bank)).toBe(285000n);
  });

  it("F12: re-importing the same statement creates no extra posted transactions", async () => {
    const again = await uploadStatement(ctx, { fileName: "feb-again.csv", contentBase64: b64(SEMI), accountId: bank });
    expect(again.errors).toContain("same_file_imported_before");
    expect(again.counts.approved).toBe(1); // only the row that was rejected last time
    expect(again.counts.duplicate).toBe(2);
    await updateRow(ctx, again.id, again.rows.find((r) => r.status === "approved")!.id, { status: "rejected" });
    await expect(commitImport(ctx, again.id)).rejects.toThrow(/No approved rows/);
    expect(await bal(bank)).toBe(285000n);
  });

  it("F13: rollback voids the batch and the history shows it", async () => {
    const r = await rollbackImport(ctx, imp.id, "wrong account");
    expect(r).toMatchObject({ voided: 2, locked: [] });
    expect(r.import.status).toBe("rolled_back");
    expect(await bal(bank)).toBe(100000n);
    const h = await callRoute(listGet, `/api/v1/workspaces/${ws}/statements`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect((h.body as { data: { id: string; status: string }[] }).data.find((x) => x.id === imp.id)?.status).toBe("rolled_back");
  });
});

describe("M07-F12 matching existing entries from other channels", () => {
  it("a manual entry with the same date and amount is marked duplicate, not posted again", async () => {
    const [d] = await saveDrafts(ctx, "manual", [{ kind: "expense", amount: "42.00", currency: "AED", date: "2026-03-03", categoryId: await catId("groceries"), financialAccountId: bank2, description: "manual" }], `m-${randomUUID()}`);
    await postDraft(ctx, d.id);
    const csv = "Date,Details,Amount\n2026-03-03,LULU,-42.00\n2026-03-04,ADNOC,-80";
    const v = await uploadStatement(ctx, { fileName: "mar.csv", contentBase64: b64(csv), accountId: bank2 });
    expect(v.rows.map((r) => r.status)).toEqual(["duplicate", "approved"]);
    expect(v.rows[0].issues).toContain("matches_existing_entry");
    await commitImport(ctx, v.id);
    expect(await bal(bank2)).toBe(-4200n - 8000n);
  });
});

describe("M07-F03/F07 XLSX, ambiguous dates, Arabic digits", () => {
  it("reads xlsx as data (formula not evaluated) and asks for a date format when 03/04 is ambiguous", async () => {
    const x = buildXlsx([
      {
        name: "كشف",
        rows: [
          ["التاريخ", "البيان", "المبلغ"],
          ["03/04/2026", "مطعم", "-٢٥٫٥٠"],
          ["05/04/2026", "تحويل وارد", { f: "SUM(1,2)", v: "300" }],
          ["06/04/2026", "=HYPERLINK(\"http://x\")", { f: "1/0" }],
        ],
      },
    ]);
    const v = await uploadStatement(ctx, { fileName: "apr.xlsx", contentBase64: b64(x), accountId: bank2 });
    expect(v.status).toBe("needs_mapping");
    expect(v.dateFormatOptions).toMatchObject({ ambiguous: true });
    const m = await callRoute(mappingPut, `/api/v1/workspaces/${ws}/statements/${v.id}/mapping`, { method: "PUT", cookie: owner.cookie, params: { workspaceId: ws, importId: v.id }, body: {} });
    expect(m.status).toBe(400);
    const s = await setMapping(ctx, v.id, { dateFormat: "DMY" });
    expect(s.status).toBe("staged");
    expect(s.rows[0]).toMatchObject({ occurredOn: "2026-04-03", amount: "-25.50", raw: ["03/04/2026", "مطعم", "-٢٥٫٥٠"] });
    expect(s.rows[1].amount).toBe("300.00");
    expect(s.rows[2]).toMatchObject({ status: "pending", description: "=HYPERLINK(\"http://x\")" });
    expect(s.rows[2].issues).toContain("bad_amount");
    const mdy = await setMapping(ctx, v.id, { dateFormat: "MDY" });
    expect(mdy.rows[0].occurredOn).toBe("2026-03-04");
  });

  it("F05: an unknown layout asks for a mapping instead of failing", async () => {
    const csv = "foo,bar,baz\n2026-05-01,X shop,-10\n2026-05-02,Y shop,-20";
    const v = await uploadStatement(ctx, { fileName: "odd.csv", contentBase64: b64(csv), accountId: bank2 });
    expect(v.status).toBe("needs_mapping");
    expect(v.rows).toHaveLength(0);
    const s = await setMapping(ctx, v.id, { mapping: { headerRow: 0, date: 0, description: 1, amount: 2 } });
    expect(s.status).toBe("staged");
    expect(s.rows.map((r) => r.amount)).toEqual(["-10.00", "-20.00"]);
  });
});

describe("M07-F08 account selection", () => {
  it("refuses an account outside the workspace and a stranger", async () => {
    await expect(uploadStatement(ctx, { fileName: "a.csv", contentBase64: b64("Date,Description,Amount\n2026-01-01,x,1"), accountId: randomUUID() })).rejects.toThrow();
    const r = await callRoute(uploadPost, `/api/v1/workspaces/${ws}/statements`, { method: "POST", cookie: stranger.cookie, params: { workspaceId: ws }, body: { fileName: "a.csv", contentBase64: b64("a"), accountId: bank } });
    expect([403, 404]).toContain(r.status);
  });

  it("refuses PDFs (not supported yet) and oversized files", async () => {
    const r = await callRoute(uploadPost, `/api/v1/workspaces/${ws}/statements`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { fileName: "s.pdf", contentBase64: b64("%PDF-1.4"), accountId: bank } });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/PDF statements are not supported yet/);
    const big = await callRoute(uploadPost, `/api/v1/workspaces/${ws}/statements`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { fileName: "b.csv", contentBase64: b64("x".repeat(2_100_000)), accountId: bank } });
    expect(big.status).toBe(400);
  });
});

describe("M07-F14 Google Sheet migration wizard", () => {
  const book = () =>
    buildXlsx([
      { name: "Expenses", rows: [["Date", "Category", "Amount", "Notes"], ["2026-06-01", "Groceries old", 120, "week 1"], ["2026-06-02", "Fuel", "80.5", ""], ["bad", "Fuel", 10, ""]] },
      { name: "Income", rows: [["Date", "Source", "Amount"], ["2026-06-01", "Salary", 5000]] },
      { name: "Category Setup", rows: [["Category", "Type"], ["Groceries old", "Expense"], ["Salary", "Income"], ["Gym", "Expense"]] },
      { name: "Budget Targets", rows: [["Category", "Monthly Target"], ["Fuel", 400]] },
    ]);
  let acct: string;
  beforeAll(async () => {
    acct = (await createAccount(ctx, { kind: "bank_current", name: "ترحيل", currency: "AED" })).id;
  });

  it("dry run reports counts, category mapping, date issues and totals without changing anything", async () => {
    const before = (await getDb().select({ id: categories.id }).from(categories).where(eq(categories.tenantId, ws))).length;
    const r = await callRoute(sheetPost, `/api/v1/workspaces/${ws}/statements/sheet-migration`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { dryRun: true, fileName: "old.xlsx", contentBase64: b64(book()) } });
    expect(r.status).toBe(200);
    const d = (r.body as { data: Awaited<ReturnType<typeof sheetMigrationDryRun>> }).data;
    expect(d.counts).toMatchObject({ expenses: 3, income: 1, categories: 3, targets: 1 });
    expect(d.totals).toMatchObject({ expenses: "210.50", income: "5000.00" });
    expect(d.dateIssues).toEqual([{ sheet: "expenses", rowNo: 4, value: "bad", issue: "bad_date" }]);
    expect(d.categoryMapping.find((m) => m.name === "Gym")).toMatchObject({ action: "create", kind: "expense" });
    expect((await getDb().select({ id: categories.id }).from(categories).where(eq(categories.tenantId, ws))).length).toBe(before);
  });

  it("commit posts the clean rows, keeps the bad-date row pending and sets targets; a second run is refused", async () => {
    const r = await sheetMigrationCommit(ctx, { fileName: "old.xlsx", contentBase64: b64(book()), accountId: acct });
    expect(r).toMatchObject({ posted: 3, pending: 1, targetsSet: 1 });
    expect(await bal(acct)).toBe(500000n - 12000n - 8050n);
    await expect(sheetMigrationCommit(ctx, { fileName: "old.xlsx", contentBase64: b64(book()), accountId: acct })).rejects.toThrow(/already migrated/);
    const rb = await rollbackImport(ctx, r.importId, "test");
    expect(rb.voided).toBe(3);
    expect(await bal(acct)).toBe(0n);
  });
});
