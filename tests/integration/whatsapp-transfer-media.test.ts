import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { aiPendingActions, receipts, smsExtractions, transactions, whatsappIdentities, whatsappInboundEvents, whatsappOutboundMessages } from "@/server/db/schema";
import { resetEnvCache } from "@/server/env";
import { listDrafts } from "@/server/services/capture";
import { createAccount, listAccounts } from "@/server/services/ledger";
import { buildInboundPayload, createLinkChallenge, handleWebhook, signPayload, simulateInbound, updateIdentityPrefs } from "@/server/services/whatsapp";
import { acceptInvitation, createInvitation } from "@/server/services/members";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { createVerifiedUser, type TestUser } from "../helpers/users";

const PHONE = "+971500000311"; // synthetic
let owner: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let current: string;
let savings: string;
let identityId: string;
let seq = 0;
const mid = () => `wamidTM${Date.now()}x${seq++}`;

const ENV_KEYS = ["WHATSAPP_MODE", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_SEND_ENABLED", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "CHANNEL_TEST_ALLOWLIST"];
afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  resetEnvCache();
});

afterAll(async () => {
  const db = getDb();
  await db.delete(whatsappOutboundMessages).where(eq(whatsappOutboundMessages.identityId, identityId));
  await db.delete(whatsappInboundEvents).where(eq(whatsappInboundEvents.identityId, identityId));
  await db.delete(whatsappIdentities).where(eq(whatsappIdentities.id, identityId));
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("wa-tm-owner");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "WA transfer" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  current = (await createAccount(ctx, { kind: "bank_current", name: "الحساب الجاري", currency: "AED", openingBalance: "2000", openingDate: "2026-01-01" })).id;
  savings = (await createAccount(ctx, { kind: "bank_savings", name: "التوفير", currency: "AED" })).id;
  await createAccount(ctx, { kind: "bank_current", name: "USD Account", currency: "USD" });
  const ch = await createLinkChallenge(owner.id, PHONE);
  await simulateInbound({ from: PHONE, id: mid(), type: "text", body: ch.message });
  await updateIdentityPrefs(owner.id, { defaultTenantId: ws, allowPreviews: true });
  identityId = (await getDb().select().from(whatsappIdentities).where(eq(whatsappIdentities.userId, owner.id)))[0].id;
});

const balance = async (id: string) => (await listAccounts(ctx)).find((a) => a.id === id)!.balanceMinor;

describe("M11-F09 WhatsApp transfer command", () => {
  it("names both accounts → a confirm card; nothing posts until Confirm; Confirm posts one linked transfer", async () => {
    const r = await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "حوّل ٥٠٠ من الجاري إلى التوفير" });
    expect(r.outcomes).toEqual(["transfer_proposed"]);
    const [action] = await getDb().select().from(aiPendingActions).where(and(eq(aiPendingActions.tenantId, ws), eq(aiPendingActions.type, "create_transfer"), eq(aiPendingActions.status, "pending")));
    expect(action.payload).toMatchObject({ fromAccountId: current, toAccountId: savings, amount: "500.00" });
    expect(await balance(savings)).toBe(0n);
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "interactive", buttonId: `act:${action.id}` })).outcomes).toEqual(["action_confirmed"]);
    expect(await balance(savings)).toBe(50000n);
    expect(await balance(current)).toBe(150000n);
    const t = await getDb().select().from(transactions).where(and(eq(transactions.tenantId, ws), eq(transactions.kind, "transfer")));
    expect(t).toHaveLength(1);
    // A second tap does nothing more.
    await simulateInbound({ from: PHONE, id: mid(), type: "interactive", buttonId: `act:${action.id}` });
    expect(await getDb().select().from(transactions).where(and(eq(transactions.tenantId, ws), eq(transactions.kind, "transfer")))).toHaveLength(1);
  });

  it("a missing destination, an unknown account or two currencies create nothing", async () => {
    const before = (await getDb().select().from(aiPendingActions).where(eq(aiPendingActions.tenantId, ws))).length;
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "حول 300 من الجاري" })).outcomes).toEqual(["transfer_incomplete"]);
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "transfer 300 from wallet to savings" })).outcomes).toEqual(["transfer_incomplete"]);
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "حول 300 من الجاري إلى USD Account" })).outcomes).toEqual(["transfer_cross_currency"]);
    expect((await getDb().select().from(aiPendingActions).where(eq(aiPendingActions.tenantId, ws))).length).toBe(before);
  });

  it("without posting permission the command is refused and nothing is proposed", async () => {
    const staff = await createVerifiedUser("wa-tm-staff");
    const bizId = (await createBusinessWorkspace({ userId: owner.id, displayName: "Owner" }, { legalName: "Synthetic WA LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" })).id;
    const bctx = (await resolveWorkspaceAccess(owner.id, bizId))!;
    await createAccount(bctx, { kind: "cash_wallet", name: "الصندوق", currency: "AED" });
    await createAccount(bctx, { kind: "bank_current", name: "البنك", currency: "AED" });
    const inv = await createInvitation(bctx, { email: staff.email, role: "contributor" });
    await acceptInvitation({ id: staff.id, email: staff.email, emailVerified: true }, inv.token);
    const biz = { workspaceId: bizId };
    const STAFF_PHONE = "+971500000312";
    const ch = await createLinkChallenge(staff.id, STAFF_PHONE);
    await simulateInbound({ from: STAFF_PHONE, id: mid(), type: "text", body: ch.message });
    await updateIdentityPrefs(staff.id, { defaultTenantId: biz.workspaceId, allowPreviews: true });
    const sid = (await getDb().select().from(whatsappIdentities).where(eq(whatsappIdentities.userId, staff.id)))[0].id;
    const r = await simulateInbound({ from: STAFF_PHONE, id: mid(), type: "text", body: "حول 100 من الصندوق إلى البنك" });
    expect(r.outcomes).toEqual(["transfer_forbidden"]);
    expect(await getDb().select().from(aiPendingActions).where(eq(aiPendingActions.tenantId, biz.workspaceId))).toHaveLength(0);
    await getDb().delete(whatsappOutboundMessages).where(eq(whatsappOutboundMessages.identityId, sid));
    await getDb().delete(whatsappInboundEvents).where(eq(whatsappInboundEvents.identityId, sid));
    await getDb().delete(whatsappIdentities).where(eq(whatsappIdentities.id, sid));
  });
});

describe("M11-F10 WhatsApp receipt and bank-alert photos", () => {
  it("(simulation) a receipt photo becomes a receipt with a draft; a PDF is redirected to the app", async () => {
    const r = await simulateInbound({ from: PHONE, id: mid(), type: "image", imageText: "Corner Shop\n05/12/2026\nChips 7.50\nTotal 7.50" });
    expect(r.outcomes).toEqual(["receipt_draft"]);
    const [rc] = await getDb().select().from(receipts).where(eq(receipts.tenantId, ws));
    expect(rc.merchant).toBe("Corner Shop");
    expect((await listDrafts(ctx)).some((d) => d.channel === "receipt" && d.amount === "7.50")).toBe(true);
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "document" })).outcomes).toEqual(["media_redirected"]);
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "image" })).outcomes).toEqual(["media_unreadable"]);
  });

  it("(live, provider stubbed) a bank-alert photo makes a draft and the reply never echoes card digits", async () => {
    Object.assign(process.env, { WHATSAPP_MODE: "live", WHATSAPP_APP_SECRET: "x".repeat(32), WHATSAPP_VERIFY_TOKEN: "y".repeat(32), WHATSAPP_SEND_ENABLED: "true", WHATSAPP_ACCESS_TOKEN: "t".repeat(40), WHATSAPP_PHONE_NUMBER_ID: "1234567890", CHANNEL_TEST_ALLOWLIST: PHONE });
    resetEnvCache();
    const sent: string[] = [];
    const jpeg = Buffer.from("ffd8ffe000104a464946000101", "hex");
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/messages")) {
        sent.push(String(init?.body));
        return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${seq++}` }] }), { status: 200 });
      }
      if (url.startsWith("https://graph.facebook.com/")) return new Response(JSON.stringify({ url: "https://lookaside.example.test/media/1", mime_type: "image/jpeg", file_size: jpeg.length }), { status: 200 });
      return new Response(jpeg, { status: 200 });
    }) as unknown as typeof fetch;
    const send = async (raw: string, transcribe: (d: string, m: string) => Promise<string>) => handleWebhook(raw, signPayload(raw, "x".repeat(32)), { fetchImpl: fakeFetch, transcribe: transcribe as never });
    const alert = "Purchase of AED 64.00 with Credit Card ending 4321 at SPINNEYS JBR on 05/12/2026. Avl Cr. Limit is AED 9,874.50";
    let seenType = "";
    const r = await send(buildInboundPayload({ from: PHONE, id: mid(), type: "image" }), async (_d, m) => ((seenType = m), alert));
    expect(r.outcomes).toEqual(["bank_alert_drafts"]);
    expect(seenType).toBe("image/jpeg");
    const ex = await getDb().select().from(smsExtractions).where(eq(smsExtractions.tenantId, ws));
    expect(ex.some((e) => e.kind === "purchase")).toBe(true);
    const rc = await send(buildInboundPayload({ from: PHONE, id: mid(), type: "image" }), async () => "SHOP 4111111111111111\n05/12/2026\nTotal 12.00");
    expect(rc.outcomes).toEqual(["receipt_draft"]);
    expect(sent.length).toBe(2);
    const all = sent.join("\n");
    expect(all).not.toContain("4321");
    expect(all).not.toContain("4111111111111111");
    expect(all).not.toContain("9,874.50");
    // Without a vision key the photo is not read and the user is told to use the app.
    const none = await send(buildInboundPayload({ from: PHONE, id: mid(), type: "image" }), null as never);
    expect(none.outcomes).toEqual(["media_unreadable"]);
    const ids = (await getDb().select({ id: receipts.id }).from(receipts).where(eq(receipts.tenantId, ws))).map((x) => x.id);
    expect(ids.length).toBeGreaterThanOrEqual(2);
  });
});
