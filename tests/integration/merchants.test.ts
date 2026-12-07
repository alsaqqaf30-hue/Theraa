import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as merchantsGet, POST as merchantsPost } from "@/app/api/v1/workspaces/[workspaceId]/merchants/route";
import { POST as rulesPost } from "@/app/api/v1/workspaces/[workspaceId]/rules/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, transactions } from "@/server/db/schema";
import { postDraft, previewCapture, saveDrafts } from "@/server/services/capture";
import { createAccount } from "@/server/services/ledger";
import { createMerchant, createRule, listMerchants, merchantOf, merchantSuggestions, setRuleActive, updateMerchant } from "@/server/services/merchants";
import { readReceiptText } from "@/server/services/receipts";
import { extractFromText } from "@/server/services/sms";
import { uploadStatement } from "@/server/services/statements";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { and, eq } from "drizzle-orm";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let bank: string;
let card: string;
let carrefour: string;
const catId = async (key: string) => (await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, ws), eq(categories.systemKey, key))))[0].id;

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("merch-owner");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Merchants" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  bank = (await createAccount(ctx, { kind: "bank_current", name: "بنك", currency: "AED", openingBalance: "5000", openingDate: "2026-01-01" })).id;
  card = (await createAccount(ctx, { kind: "credit_card", name: "بطاقة", currency: "AED" })).id;
  for (const [d, amt] of [["CARREFOUR MOE #123 DUBAI", "50"], ["Carrefour Mall of the Emirates", "70"], ["UBER TRIP 8812", "20"], ["Uber trip", "15"]] as const) {
    const [x] = await saveDrafts(ctx, "manual", [{ kind: "expense", amount: amt, currency: "AED", date: "2026-11-10", categoryId: await catId("shopping"), financialAccountId: bank, description: d }], `m-${randomUUID()}`);
    await postDraft(ctx, x.id);
  }
});

describe("M06-F13 merchant directory", () => {
  it("two spellings map to one merchant; raw descriptions are unchanged", async () => {
    const r = await callRoute(merchantsPost, `/api/v1/workspaces/${ws}/merchants`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { name: "Carrefour", aliases: ["CARREFOUR MOE", "Carrefour Mall of the Emirates"], phone: "+97140000000" } });
    expect(r.status).toBe(201);
    carrefour = (r.body as { data: { id: string } }).data.id;
    const m = (await listMerchants(ctx)).find((x) => x.id === carrefour)!;
    expect(m.count).toBe(2);
    expect(m.spent).toBe("120.00");
    expect(m.rawSpellings.sort()).toEqual(["CARREFOUR MOE #123 DUBAI", "Carrefour Mall of the Emirates"]);
    const raw = await getDb().select({ d: transactions.description }).from(transactions).where(and(eq(transactions.tenantId, ws), eq(transactions.kind, "expense")));
    expect(raw.map((x) => x.d)).toContain("CARREFOUR MOE #123 DUBAI");
    expect((await merchantOf(ctx, "carrefour moe 999"))?.id).toBe(carrefour);
  });

  it("a spelling cannot belong to two merchants; suggestions list unmapped repeats", async () => {
    const other = await createMerchant(ctx, { name: "Spinneys" });
    await expect(updateMerchant(ctx, other.id, { addAliases: ["Carrefour MOE"] })).rejects.toThrow(/another merchant/);
    const s = await merchantSuggestions(ctx);
    expect(s.map((x) => x.name)).toContain("uber trip");
    const g = await callRoute(merchantsGet, `/api/v1/workspaces/${ws}/merchants`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect(g.status).toBe(200);
  });
});

describe("M10-F06 user rules", () => {
  it("a rule overrides the parser's suggestion in typed capture", async () => {
    const before = await previewCapture(ctx, "دفعت 40 درهم كارفور");
    const r = await callRoute(rulesPost, `/api/v1/workspaces/${ws}/rules`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { phrase: "كارفور", categoryId: await catId("groceries"), financialAccountId: card } });
    expect(r.status).toBe(201);
    const after = await previewCapture(ctx, "دفعت 40 درهم كارفور");
    expect(after.items[0]).toMatchObject({ categoryId: await catId("groceries"), financialAccountId: card });
    expect(after.items[0].warnings).toContain("rule_applied");
    expect(before.items[0].warnings).not.toContain("rule_applied");
  });

  it("merchant rules apply to bank SMS, receipts and statement rows; priority decides", async () => {
    await createRule(ctx, { merchantId: carrefour, categoryId: await catId("groceries"), priority: 50 });
    const pharmacy = await createRule(ctx, { phrase: "Carrefour pharmacy", categoryId: await catId("health"), priority: 10 });
    const sms = await extractFromText(ctx, { text: "Purchase of AED 33.00 at CARREFOUR MOE on 01/12/2026" });
    expect(sms.items[0].draft!.categoryId).toBe(await catId("groceries"));
    const rc = await readReceiptText(ctx, { text: "CARREFOUR PHARMACY MOE\n01/12/2026\nTotal 12.00" });
    expect(rc).toMatchObject({ suggestionReason: "rule", suggestedCategoryId: await catId("health") });
    const st = await uploadStatement(ctx, { fileName: "x.csv", contentBase64: Buffer.from("Date,Description,Amount\n2026-12-02,CARREFOUR MOE,-44.00").toString("base64"), accountId: bank });
    expect(st.rows[0].categoryId).toBe(await catId("groceries"));
    await setRuleActive(ctx, pharmacy.id, false);
    const rc2 = await readReceiptText(ctx, { text: "CARREFOUR PHARMACY MOE\n02/12/2026\nTotal 13.00" });
    expect(rc2.suggestedCategoryId).toBe(await catId("groceries"));
  });

  it("a rule never overrides validation: wrong-kind categories are refused, archived ones are ignored", async () => {
    await expect(createRule(ctx, { phrase: "salary", kind: "income", categoryId: await catId("groceries") })).rejects.toThrow();
    const [c] = await getDb().insert(categories).values({ tenantId: ws, kind: "expense", nameAr: "مؤقت", nameEn: "Temp", sortOrder: 999 }).returning({ id: categories.id });
    await createRule(ctx, { phrase: "zzshop", categoryId: c.id, priority: 1 });
    await getDb().update(categories).set({ archivedAt: new Date() }).where(eq(categories.id, c.id));
    const p = await previewCapture(ctx, "دفعت 10 درهم zzshop");
    expect(p.items[0].categoryId).not.toBe(c.id);
  });
});
