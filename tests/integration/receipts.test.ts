import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as attachPost } from "@/app/api/v1/workspaces/[workspaceId]/receipts/[receiptId]/attach/route";
import { POST as filePost } from "@/app/api/v1/workspaces/[workspaceId]/receipts/file/route";
import { GET as listGet, POST as textPost } from "@/app/api/v1/workspaces/[workspaceId]/receipts/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories } from "@/server/db/schema";
import { postDraft, saveDrafts } from "@/server/services/capture";
import { createAccount } from "@/server/services/ledger";
import { exportReceiptsCsv, listReceipts, readReceiptFile, readReceiptText, receiptNoMatch, type ReceiptView } from "@/server/services/receipts";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { and, eq, sql } from "drizzle-orm";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let bank: string;
const PDF = Buffer.from("%PDF-1.4\n%fake").toString("base64");
const catId = async (key: string) => (await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, ws), eq(categories.systemKey, key))))[0].id;
const expenses = async () => Number(((await getDb().execute(sql`select count(*)::int as n from transactions where tenant_id = ${ws} and kind = 'expense' and status in ('posted','reconciled')`)) as unknown as { n: number }[])[0].n);

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("rcpt-owner");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Receipts" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  bank = (await createAccount(ctx, { kind: "bank_current", name: "بنك", currency: "AED", openingBalance: "5000", openingDate: "2026-01-01" })).id;
});

const RECEIPT = ["SPINNEYS JUMEIRAH", "Tax Invoice No: T-7781", "Date 05/12/2026", "Apples 40.00", "2 x Water 30.00 60.00", "Subtotal 100.00", "VAT 5% 5.00", "Total AED 105.00"].join("\n");

describe("M09-F03/F04/F06 typed receipt → draft", () => {
  it("reads 100 + 5 VAT as 105 and makes a draft with a suggested (editable) category", async () => {
    const r = await callRoute(textPost, `/api/v1/workspaces/${ws}/receipts`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { text: RECEIPT } });
    expect(r.status).toBe(201);
    const v = (r.body as { data: ReceiptView }).data;
    expect(v.fields).toMatchObject({ merchant: "SPINNEYS JUMEIRAH", date: "2026-12-05", reference: "T-7781", subtotal: "100.00", vat: "5.00", gross: "105.00" });
    expect(v.fields.checks).toMatchObject({ totalsOk: true, itemsOk: true });
    expect(v.status).toBe("review");
    expect(v.suggestionReason).toBe("merchant_words");
    expect(v.draft).toMatchObject({ amount: "105.00", currency: "AED", date: "2026-12-05", categoryId: await catId("groceries"), channel: "receipt", status: "draft" });
  });

  it("a missing date stays empty, so the user must choose it", async () => {
    const v = await readReceiptText(ctx, { text: "Corner Shop\nChips 7.50\nTotal 7.50" });
    expect(v.fields.date).toBeNull();
    expect(v.draft!.missing).toContain("date");
  });
});

describe("M09-F07 match receipt to an existing payment", () => {
  it("attaching a receipt to the existing 105 expense leaves one expense", async () => {
    const [d] = await saveDrafts(ctx, "manual", [{ kind: "expense", amount: "105", currency: "AED", date: "2026-11-20", categoryId: await catId("groceries"), financialAccountId: bank, description: "Lulu hypermarket" }], `m-${randomUUID()}`);
    const txn = (await postDraft(ctx, d.id)).transactionId!;
    const before = await expenses();
    const v = await readReceiptText(ctx, { text: "LULU HYPERMARKET\n21/11/2026\nSubtotal 100.00\nVAT 5.00\nTotal 105.00" });
    expect(v.status).toBe("match_suggested");
    expect(v.candidates.map((c) => c.id)).toEqual([txn]);
    expect(v.draft).toBeNull();
    const a = await callRoute(attachPost, `/api/v1/workspaces/${ws}/receipts/${v.id}/attach`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, receiptId: v.id }, body: { transactionId: txn } });
    expect(a.status).toBe(200);
    expect((a.body as { data: ReceiptView }).data).toMatchObject({ status: "matched", transactionId: txn });
    expect(await expenses()).toBe(before);
    // A second receipt for the same payment is not offered that payment again.
    const again = await readReceiptText(ctx, { text: "LULU HYPERMARKET\n21/11/2026\nTotal 105.00" });
    expect(again.candidates).toHaveLength(0);
    expect(again.status).toBe("review");
  });

  it("declining the match creates a draft instead", async () => {
    const [d] = await saveDrafts(ctx, "manual", [{ kind: "expense", amount: "42", currency: "AED", date: "2026-11-25", categoryId: await catId("dining"), financialAccountId: bank, description: "x" }], `m-${randomUUID()}`);
    await postDraft(ctx, d.id);
    const v = await readReceiptText(ctx, { text: "Some Cafe\n25/11/2026\nTotal 42.00" });
    expect(v.status).toBe("match_suggested");
    const n = await receiptNoMatch(ctx, v.id);
    expect(n).toMatchObject({ status: "review", draft: { amount: "42.00", status: "draft" } });
  });

  it("history beats merchant words for the category suggestion", async () => {
    const [d] = await saveDrafts(ctx, "manual", [{ kind: "expense", amount: "12", currency: "AED", date: "2026-10-01", categoryId: await catId("entertainment"), financialAccountId: bank, description: "Starbucks with team" }], `m-${randomUUID()}`);
    await postDraft(ctx, d.id);
    const v = await readReceiptText(ctx, { text: "Starbucks Marina\n02/12/2026\nTotal 19.00" });
    expect(v.suggestionReason).toBe("history");
    expect(v.suggestedCategoryId).toBe(await catId("entertainment"));
  });
});

describe("M09-F01/F02 photo and PDF", () => {
  it("a PDF receipt is transcribed (injected transcriber) and read; nothing about the file is stored but its name", async () => {
    const v = await readReceiptFile(ctx, { fileBase64: PDF, mediaType: "application/pdf", fileName: "bill.pdf" }, undefined, { transcribe: async () => "صيدلية الشفاء\nالتاريخ ٠٤/١٢/٢٠٢٦\nدواء ٤٠٫٠٠\nالمجموع الفرعي ٤٠٫٠٠\nضريبة القيمة المضافة ٢٫٠٠\nالإجمالي ٤٢٫٠٠ درهم" });
    expect(v).toMatchObject({ source: "pdf", fileName: "bill.pdf", fields: { gross: "42.00", vat: "2.00" }, draft: { amount: "42.00", categoryId: await catId("health") } });
  });

  it("without a vision provider the server says so (503); a renamed file is refused", async () => {
    const r = await callRoute(filePost, `/api/v1/workspaces/${ws}/receipts/file`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { fileBase64: PDF, mediaType: "application/pdf" } });
    expect(r.status).toBe(503);
    const bad = await callRoute(filePost, `/api/v1/workspaces/${ws}/receipts/file`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { fileBase64: PDF, mediaType: "image/png" } });
    expect(bad.status).toBe(400);
  });
});

describe("M09-F05 line items", () => {
  it("a line-item mismatch is flagged on the receipt", async () => {
    const v = await readReceiptText(ctx, { text: "Shop\nItem A 10.00\nItem B 15.00\nSubtotal 30.00\nTotal 30.00" });
    expect(v.fields.checks.itemsOk).toBe(false);
  });
});

describe("M09-F08 archive and export", () => {
  it("search by merchant and date; CSV export needs data:export and neutralises formulas", async () => {
    expect((await listReceipts(ctx, { q: "spinneys" })).map((r) => r.fields.merchant)).toEqual(["SPINNEYS JUMEIRAH"]);
    expect((await listReceipts(ctx, { from: "2026-12-04", to: "2026-12-04" })).map((r) => r.fields.merchant)).toEqual(["صيدلية الشفاء"]);
    await readReceiptText(ctx, { text: "=HYPERLINK(\"x\")\nTotal 1.00" });
    const body = await exportReceiptsCsv(ctx);
    expect(body).toContain("SPINNEYS JUMEIRAH");
    expect(body).toContain("'=HYPERLINK");
    const stranger = await createVerifiedUser("rcpt-stranger");
    const s = await callRoute(listGet, `/api/v1/workspaces/${ws}/receipts`, { cookie: stranger.cookie, params: { workspaceId: ws } });
    expect([403, 404]).toContain(s.status);
  });
});
