import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as accountPost } from "@/app/api/v1/workspaces/[workspaceId]/sms/[extractionId]/account/route";
import { GET as smsGet, POST as smsPost } from "@/app/api/v1/workspaces/[workspaceId]/sms/route";
import { POST as shotPost } from "@/app/api/v1/workspaces/[workspaceId]/sms/screenshot/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { captureDrafts, smsExtractions } from "@/server/db/schema";
import { postDraft } from "@/server/services/capture";
import { createAccount } from "@/server/services/ledger";
import { createDebitCard, updateAccount } from "@/server/services/accounts";
import { extractFromScreenshot, extractFromText, purgeExpiredSms, setRetention, type ExtractionView } from "@/server/services/sms";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { eq, sql } from "drizzle-orm";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let card: string;
let bankA: string;

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").toString("base64");

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("sms-owner");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "SMS" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  bankA = (await createAccount(ctx, { kind: "bank_current", name: "بنك أ", currency: "AED", openingBalance: "1000", openingDate: "2026-01-01" })).id;
  card = (await createAccount(ctx, { kind: "credit_card", name: "بطاقة ائتمان", currency: "AED" })).id;
  await updateAccount(ctx, card, { maskedIdentifier: "4321" });
  await updateAccount(ctx, bankA, { maskedIdentifier: "7777" });
});

describe("M08-F02/F04 pasted alert", () => {
  it("a pasted debit alert becomes an editable draft, matched to the card by its last four digits; nothing is posted", async () => {
    const r = await callRoute(smsPost, `/api/v1/workspaces/${ws}/sms`, {
      method: "POST",
      cookie: owner.cookie,
      params: { workspaceId: ws },
      body: { text: "Purchase of AED 125.50 with Credit Card ending 4321 at CARREFOUR MOE on 05/12/2026. Avl Cr. Limit is AED 9,874.50" },
    });
    expect(r.status).toBe(201);
    const [x] = (r.body as { data: { items: ExtractionView[] } }).data.items;
    expect(x).toMatchObject({ kind: "purchase", status: "draft", fields: { amount: "125.50", currency: "AED", merchant: "CARREFOUR MOE", last4: "4321", date: "2026-12-05" } });
    expect(x.draft).toMatchObject({ status: "draft", kind: "expense", amount: "125.50", financialAccountId: card, date: "2026-12-05", channel: "sms" });
    expect(x.draft!.missing).toEqual(["category"]);
    expect(x.snippet).toContain("[balance]");
    expect(x.snippet).not.toContain("9,874.50");
  });

  it("the same alert pasted twice returns the same draft", async () => {
    const text = "تم خصم مبلغ ١٢٥٫٥٠ درهم من بطاقتك المنتهية ب ٤٣٢١ لدى مطعم السعادة بتاريخ ٠٦/١٢/٢٠٢٦";
    const a = await extractFromText(ctx, { text });
    const b = await extractFromText(ctx, { text });
    expect(a.items[0].fields.amount).toBe("125.50");
    expect(b.items[0].id).toBe(a.items[0].id);
    expect(b.items[0].draft!.id).toBe(a.items[0].draft!.id);
  });

  it("missing account and date stay empty, not invented", async () => {
    const { items } = await extractFromText(ctx, { text: "You spent USD 40.00 at AMAZON" });
    expect(items[0].draft).toMatchObject({ financialAccountId: null, date: null, currency: "USD" });
    expect(items[0].draft!.missing).toEqual(expect.arrayContaining(["date", "account", "category"]));
  });
});

describe("M08-F05 kinds", () => {
  it("OTP-only and balance-only messages produce no transaction; refunds and transfers wait for review", async () => {
    const before = (await getDb().select({ id: captureDrafts.id }).from(captureDrafts).where(eq(captureDrafts.tenantId, ws))).length;
    const { items } = await extractFromText(ctx, {
      text: ["Your OTP for AED 99.00 at NOON is 482913. Do not share.", "", "Your available balance in A/C XXXX7777 is AED 5,430.20", "", "Refund of AED 50.00 from NOON credited to card ending 4321", "", "تم تحويل مبلغ 300 درهم من حسابك إلى أحمد"].join("\n"),
    });
    expect(items.map((i) => [i.kind, i.status])).toEqual([
      ["otp", "no_transaction"],
      ["balance", "no_transaction"],
      ["refund", "needs_review"],
      ["transfer_out", "needs_review"],
    ]);
    expect((await getDb().select({ id: captureDrafts.id }).from(captureDrafts).where(eq(captureDrafts.tenantId, ws))).length).toBe(before);
  });
});

describe("M08-F09 data minimisation", () => {
  it("an OTP is never stored: not in alerts, drafts or the audit log", async () => {
    await extractFromText(ctx, { text: "رمز التحقق الخاص بك هو 731904 لعملية بمبلغ 20 درهم" });
    const hits = await getDb().execute(sql`
      select (select count(*) from sms_extractions s where s.tenant_id = ${ws} and (s.snippet like '%731904%' or s.fields::text like '%731904%'))
           + (select count(*) from capture_drafts d where d.tenant_id = ${ws} and coalesce(d.description, '') like '%731904%')
           + (select count(*) from audit_events a where a.tenant_id = ${ws} and (coalesce(a.metadata::text, '') || coalesce(a.after::text, '')) like '%731904%') as n`);
    expect(Number((hits as unknown as { n: string }[])[0].n)).toBe(0);
    const [otp] = await getDb().select().from(smsExtractions).where(sql`${smsExtractions.tenantId} = ${ws} and ${smsExtractions.kind} = 'otp'`).limit(1);
    expect(otp).toMatchObject({ snippet: null, messageHash: null });
  });

  it("retention deletes snippets after the chosen period", async () => {
    await setRetention(ctx, 1);
    const n = await purgeExpiredSms(new Date(Date.now() + 2 * 86_400_000));
    expect(n).toBeGreaterThan(0);
    const left = await getDb().select({ id: smsExtractions.id }).from(smsExtractions).where(eq(smsExtractions.tenantId, ws));
    expect(left).toHaveLength(0);
    await setRetention(ctx, 30);
  });
});

describe("M08-F06 account matching", () => {
  it("two cards sharing a suffix ask the user to choose instead of guessing", async () => {
    const dc = await createDebitCard(ctx, { name: "مدى", linkedAccountId: bankA, maskedIdentifier: "4321" });
    const { items } = await extractFromText(ctx, { text: "Purchase of AED 15.00 with card ending 4321 at BAKERY on 07/12/2026" });
    const x = items[0];
    expect(x.status).toBe("needs_account");
    expect(x.draft!.financialAccountId).toBeNull();
    expect(x.candidates.map((c) => c.id).sort()).toEqual([card, dc.id].sort());
    const bad = await callRoute(accountPost, `/api/v1/workspaces/${ws}/sms/${x.id}/account`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, extractionId: x.id }, body: { accountId: bankA } });
    expect(bad.status).toBe(400);
    const ok = await callRoute(accountPost, `/api/v1/workspaces/${ws}/sms/${x.id}/account`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, extractionId: x.id }, body: { accountId: dc.id } });
    expect(ok.status).toBe(200);
    expect((ok.body as { data: ExtractionView }).data).toMatchObject({ status: "draft", draft: { financialAccountId: dc.id } });
  });
});

describe("M08-F07/F08 several alerts; review before posting", () => {
  it("three alerts in one paste give three drafts, none posted until the user posts them", async () => {
    const { items } = await extractFromText(ctx, {
      text: ["Purchase of AED 10.00 at CAFE A on 01/12/2026 card ending 7777", "Purchase of AED 20.00 at CAFE B on 02/12/2026 card ending 7777", "Purchase of AED 30.00 at CAFE C on 03/12/2026 card ending 7777"].join("\n"),
    });
    expect(items).toHaveLength(3);
    expect(items.every((i) => i.draft?.status === "draft")).toBe(true);
    await expect(postDraft(ctx, items[0].draft!.id)).rejects.toThrow();
    expect(items[0].draft!.missing).toContain("category");
  });
});

describe("M08-F01/F03 screenshots", () => {
  it("without a vision provider the server says so (503) instead of pretending", async () => {
    const prev = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    const r = await callRoute(shotPost, `/api/v1/workspaces/${ws}/sms/screenshot`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { imageBase64: PNG, mediaType: "image/png" } });
    if (prev) process.env.ANTHROPIC_API_KEY = prev;
    expect([503]).toContain(r.status);
  });

  it("a transcribed screenshot with three alerts gives three drafts (transcriber injected; image not stored)", async () => {
    const r = await extractFromScreenshot(ctx, { imageBase64: PNG, mediaType: "image/png" }, undefined, {
      transcribe: async () => "تم خصم ٤٥ درهم لدى صيدلية بتاريخ ٠٤/١٢/٢٠٢٦\n\nتم خصم ٥٥ درهم لدى مخبز بتاريخ ٠٤/١٢/٢٠٢٦\n\nتم خصم ٦٥ درهم لدى مقهى بتاريخ ٠٤/١٢/٢٠٢٦",
    });
    expect(r.items).toHaveLength(3);
    expect(r.items.map((i) => [i.source, i.draft?.channel, i.fields.amount])).toEqual([
      ["screenshot", "screenshot", "45"],
      ["screenshot", "screenshot", "55"],
      ["screenshot", "screenshot", "65"],
    ]);
    await expect(extractFromScreenshot(ctx, { imageBase64: Buffer.from("not an image").toString("base64"), mediaType: "image/png" }, undefined, { transcribe: async () => "" })).rejects.toThrow();
  });

  it("lists the alerts", async () => {
    const r = await callRoute(smsGet, `/api/v1/workspaces/${ws}/sms`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect(r.status).toBe(200);
    expect((r.body as { data: { retentionDays: number; items: unknown[] } }).data.retentionDays).toBe(30);
  });
});
