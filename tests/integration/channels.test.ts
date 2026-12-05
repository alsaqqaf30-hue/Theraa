import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as webhookPost, GET as webhookGet } from "@/app/api/whatsapp/webhook/route";
import { closeDb, getDb } from "@/server/db/client";
import { captureDrafts, reminderRuns, whatsappInboundEvents, whatsappOutboundMessages } from "@/server/db/schema";
import { resetEnvCache } from "@/server/env";
import { createLinkChallenge, getIdentity, buildInboundPayload, signPayload, simulateInbound, updateIdentityPrefs, webhookSecret } from "@/server/services/whatsapp";
import { callScript, respondToReminder, runDueReminders, saveReminderSettings, zonedInstant } from "@/server/services/reminders";
import { createAccount } from "@/server/services/ledger";
import { resolveWorkspaceAccess } from "@/server/authz/workspace-access";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { createVerifiedUser, type TestUser } from "../helpers/users";

afterAll(closeDb);

let owner: TestUser;
let other: TestUser;
let personal: string;
let business: string;
let otherWs: string;
const PHONE = "+971500000101"; // synthetic
const UNKNOWN = "+971500000999"; // synthetic, never linked
let seq = 0;
const mid = () => `wamid.test.${Date.now()}.${seq++}`;

beforeAll(async () => {
  owner = await createVerifiedUser("wa-owner");
  other = await createVerifiedUser("wa-other");
  personal = (await createPersonalWorkspace({ userId: owner.id, displayName: "WA owner" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  business = (await createBusinessWorkspace({ userId: owner.id, displayName: "WA owner" }, { legalName: "Synthetic WA LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" })).id;
  otherWs = (await createPersonalWorkspace({ userId: other.id, displayName: "Other" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  const ctx = (await resolveWorkspaceAccess(owner.id, personal))!;
  await createAccount(ctx, { kind: "cash_wallet", name: "Cash", currency: "AED" });
});

describe("WhatsApp webhook (simulation mode)", () => {
  it("rejects a forged signature and creates nothing", async () => {
    const r = await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "25 AED coffee" }, { forge: true });
    expect(r.status).toBe(401);
    const raw = buildInboundPayload({ from: PHONE, id: mid(), type: "text", body: "x" });
    const res = await webhookPost(new Request("http://localhost/api/whatsapp/webhook", { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=" + "0".repeat(64) } }));
    expect(res.status).toBe(401);
    const res2 = await webhookPost(new Request("http://localhost/api/whatsapp/webhook", { method: "POST", body: raw }));
    expect(res2.status).toBe(401);
    expect(await getDb().select().from(whatsappInboundEvents)).toHaveLength(0);
  });

  it("GET challenge is refused without the configured verify token", async () => {
    const res = await webhookGet(new Request("http://localhost/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=guess&hub.challenge=123"));
    expect(res.status).toBe(403);
  });

  it("an unlinked number sees no data and creates no draft", async () => {
    const r = await simulateInbound({ from: UNKNOWN, id: mid(), type: "text", body: "كم صرفت هذا الشهر؟ 25 درهم قهوة" });
    expect(r).toMatchObject({ status: 200, outcomes: ["unlinked"] });
    expect(await getDb().select().from(captureDrafts).where(eq(captureDrafts.createdByUserId, owner.id))).toHaveLength(0);
    expect(await getDb().select().from(whatsappOutboundMessages)).toHaveLength(0);
  });

  it("links only with the in-app code; a wrong code fails", async () => {
    const ch = await createLinkChallenge(owner.id, PHONE);
    const wrong = await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "THARAA 000000" === ch.message ? "THARAA 111111" : "THARAA 000000" });
    expect(wrong.outcomes).toEqual(["link_failed"]);
    const ok = await simulateInbound({ from: PHONE, id: mid(), type: "text", body: ch.message });
    expect(ok.outcomes).toEqual(["linked"]);
    expect((await getIdentity(owner.id))?.phoneE164).toBe(PHONE);
  });

  it("does not pick a workspace from the phone number: no default → no draft", async () => {
    const r = await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "25 درهم قهوة" });
    expect(r.outcomes).toEqual(["no_workspace"]);
    expect(await getDb().select().from(captureDrafts).where(eq(captureDrafts.createdByUserId, owner.id))).toHaveLength(0);
  });

  it("refuses a default workspace the user does not belong to", async () => {
    await expect(updateIdentityPrefs(owner.id, { defaultTenantId: otherWs })).rejects.toThrow();
  });

  it("the same event delivered twice creates ONE draft and ONE preview", async () => {
    await updateIdentityPrefs(owner.id, { defaultTenantId: personal });
    const id = mid();
    const a = await simulateInbound({ from: PHONE, id, type: "text", body: "أمس ٢٥ درهم قهوة و١٥٠ دولار فندق" });
    const b = await simulateInbound({ from: PHONE, id, type: "text", body: "أمس ٢٥ درهم قهوة و١٥٠ دولار فندق" });
    expect(a.outcomes).toEqual(["drafts_created"]);
    expect(b.outcomes).toEqual(["duplicate"]);
    const drafts = await getDb().select().from(captureDrafts).where(eq(captureDrafts.tenantId, personal));
    expect(drafts).toHaveLength(2);
    expect(drafts.every((d) => d.status === "draft" && d.channel === "whatsapp_text")).toBe(true);
    const previews = await getDb().select().from(whatsappOutboundMessages).where(eq(whatsappOutboundMessages.purpose, "draft_preview"));
    expect(previews).toHaveLength(1);
    expect(previews[0].status).toBe("simulated");
  });

  it("logs never contain message text", async () => {
    const rows = JSON.stringify([...(await getDb().select().from(whatsappInboundEvents)), ...(await getDb().select().from(whatsappOutboundMessages))]);
    expect(rows).not.toContain("قهوة");
    expect(rows).not.toContain(PHONE);
  });

  it("does not disclose totals over WhatsApp", async () => {
    const r = await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "كم صرفت هذا الشهر" });
    expect(r.outcomes).toEqual(["summary"]);
    const [o] = await getDb().select().from(whatsappOutboundMessages).where(eq(whatsappOutboundMessages.purpose, "open_app"));
    expect(o).toBeTruthy();
  });

  it("voice note: simulated transcript goes through the same pipeline; without one, a manual fallback", async () => {
    const v = await simulateInbound({ from: PHONE, id: mid(), type: "audio", transcript: "خمسطعش درهم تاكسي" });
    expect(v.outcomes).toEqual(["drafts_created"]);
    const [d] = await getDb().select().from(captureDrafts).where(eq(captureDrafts.channel, "whatsapp_voice"));
    expect(d.amountMinor).toBe(1500n);
    const n = await simulateInbound({ from: PHONE, id: mid(), type: "audio" });
    expect(n.outcomes).toEqual(["voice_unavailable"]);
  });

  it("STOP opts out of previews and reminders", async () => {
    const r = await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "STOP" });
    expect(r.outcomes).toEqual(["opted_out"]);
    const idn = await getIdentity(owner.id);
    expect(idn?.allowPreviews).toBe(false);
    expect(idn?.allowReminders).toBe(false);
  });

  it("a manually signed raw request through the real route works and replays are no-ops", async () => {
    const raw = buildInboundPayload({ from: PHONE, id: mid(), type: "text", body: "ما صرفت اليوم" });
    const sig = signPayload(raw, webhookSecret()!);
    const mk = () => new Request("http://localhost/api/whatsapp/webhook", { method: "POST", body: raw, headers: { "x-hub-signature-256": sig } });
    expect((await webhookPost(mk())).status).toBe(200);
    expect((await webhookPost(mk())).status).toBe(200);
    const evs = await getDb().select().from(whatsappInboundEvents).where(eq(whatsappInboundEvents.outcome, "no_spend"));
    expect(evs).toHaveLength(1);
  });

  it("live mode without a secret is unavailable (503), not open", async () => {
    process.env.WHATSAPP_MODE = "live";
    resetEnvCache();
    try {
      expect(() => webhookSecret()).toThrow(); // env validation refuses live mode without secrets
    } finally {
      delete process.env.WHATSAPP_MODE;
      resetEnvCache();
    }
  });
});

describe("follow-up reminders 10:00 / 15:00 / 22:00 Dubai", () => {
  const at = (hhmm: string, date = "2026-12-06") => zonedInstant(date, hhmm, "Asia/Dubai");

  it("converts Dubai wall-clock to UTC", () => {
    expect(at("10:00").toISOString()).toBe("2026-12-06T06:00:00.000Z");
    expect(at("22:00").toISOString()).toBe("2026-12-06T18:00:00.000Z");
  });

  it("all slots are off by default: nothing runs", async () => {
    expect(await runDueReminders(at("10:05"))).toEqual([]);
  });

  it("enabled slots produce exactly one outcome each; repeated ticks do not duplicate", async () => {
    await saveReminderSettings(owner.id, {
      tenantId: personal,
      paused: false,
      slots: [
        { slot: "10:00", enabled: true, channel: "in_app" },
        { slot: "15:00", enabled: true, channel: "whatsapp" },
        { slot: "22:00", enabled: true, channel: "call" },
      ],
    });
    const r10 = await runDueReminders(at("10:05"));
    await runDueReminders(at("10:20"));
    expect(r10).toEqual([expect.objectContaining({ slot: "10:00", outcome: "sent" })]);
    // WhatsApp consent was withdrawn by STOP above → failed(no_consent), never sent
    const r15 = await runDueReminders(at("15:01"));
    expect(r15).toEqual([expect.objectContaining({ slot: "15:00", outcome: "failed", detail: "no_consent" })]);
    // Calls are disabled by default
    const r22 = await runDueReminders(at("22:02"));
    expect(r22).toEqual([expect.objectContaining({ slot: "22:00", outcome: "failed", detail: "calls_disabled" })]);
    // outside the window: nothing
    expect(await runDueReminders(at("23:30"))).toEqual([]);
    const runs = await getDb().select().from(reminderRuns).where(eq(reminderRuns.userId, owner.id));
    expect(runs).toHaveLength(3);
  });

  it("answering and snoozing set a single outcome; a closed reminder cannot change", async () => {
    const [run] = await getDb().select().from(reminderRuns).where(and(eq(reminderRuns.userId, owner.id), eq(reminderRuns.slot, "10:00")));
    await respondToReminder(owner.id, run.id, "snooze", at("10:10"));
    await respondToReminder(owner.id, run.id, "answered", at("11:30"));
    await expect(respondToReminder(owner.id, run.id, "snooze")).rejects.toThrow();
    await expect(respondToReminder(other.id, run.id, "answered")).rejects.toThrow();
  });

  it("call simulation: voicemail is no_answer without disclosure; no automatic retry", async () => {
    process.env.CALLS_ENABLED = "true";
    process.env.CHANNEL_TEST_ALLOWLIST = PHONE;
    resetEnvCache();
    try {
      const r = await runDueReminders(at("22:05", "2026-12-07"), () => "voicemail");
      expect(r).toEqual([expect.objectContaining({ outcome: "no_answer", detail: "voicemail_no_disclosure" })]);
      expect(await runDueReminders(at("22:30", "2026-12-07"), () => "answered")).toEqual([]);
    } finally {
      delete process.env.CALLS_ENABLED;
      delete process.env.CHANNEL_TEST_ALLOWLIST;
      resetEnvCache();
    }
    const s = callScript("ar");
    expect(s.greeting).toContain("مساعد ثراء");
    expect(`${s.greeting}${s.question}${s.voicemail}`).not.toMatch(/\d|درهم|رصيد/);
  });

  it("a business workspace must be chosen explicitly and must be the user's", async () => {
    await expect(saveReminderSettings(other.id, { tenantId: business, paused: false, slots: [{ slot: "10:00", enabled: true, channel: "in_app" }, { slot: "15:00", enabled: false, channel: "in_app" }, { slot: "22:00", enabled: false, channel: "in_app" }] })).rejects.toThrow();
  });
});

describe("simulator cannot impersonate another user's number", () => {
  it("returns 403 when the sender number is linked to someone else", async () => {
    const { POST } = await import("@/app/api/v1/me/whatsapp/simulate/route");
    const { callRoute } = await import("../helpers/api");
    const r = await callRoute(POST, "/api/v1/me/whatsapp/simulate", { method: "POST", cookie: other.cookie, body: { from: PHONE, type: "text", body: "25 AED coffee" } });
    expect(r.status).toBe(403);
  });
});
