import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { GET as cronGet } from "@/app/api/cron/reminders/route";
import { POST as twilioVoicePost } from "@/app/api/calls/twilio/voice/route";
import { closeDb, getDb } from "@/server/db/client";
import { aiPendingActions, callSessions, captureDrafts, pushSubscriptions, reminderRuns, reminderSettings, reminderSlots, whatsappIdentities, whatsappInboundEvents, whatsappOutboundMessages } from "@/server/db/schema";
import { resetEnvCache } from "@/server/env";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { decideAgentAction, runAgent, type CreateMessage } from "@/server/services/agent";
import { callbackUrl, gatherTwiml, handleCallStatus, placeReminderCall, twilioSignature, verifyTwilio, voiceTwiml } from "@/server/services/calls";
import { listDrafts } from "@/server/services/capture";
import { createAccount, periodSummary } from "@/server/services/ledger";
import { runDueReminders, saveReminderSettings } from "@/server/services/reminders";
import { savePushSubscription, sendPush } from "@/server/services/push";
import { createLinkChallenge, sendWhatsApp, simulateInbound, updateIdentityPrefs } from "@/server/services/whatsapp";
import { createPersonalWorkspace, listCategories } from "@/server/services/workspaces";
import { createVerifiedUser, type TestUser } from "../helpers/users";

// Other channel test files count rows globally: leave the shared tables as we found them.
afterAll(async () => {
  const db = getDb();
  await db.delete(callSessions);
  await db.delete(whatsappOutboundMessages);
  await db.delete(whatsappInboundEvents);
  await db.delete(reminderRuns);
  await db.delete(reminderSlots);
  await db.delete(reminderSettings);
  await db.delete(whatsappIdentities);
  await closeDb();
});

let owner: TestUser;
let other: TestUser;
let ws: string;
let otherWs: string;
let ctx: WorkspaceContext;
let otherCtx: WorkspaceContext;
let cashId: string;
let foodId: string;
let otherFoodId: string;
const PHONE = "+971500000201"; // synthetic
let seq = 0;
const mid = () => `wamid.agent.${Date.now()}.${seq++}`;

const ENV_KEYS = ["AI_DAILY_REQUEST_LIMIT", "WHATSAPP_MODE", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_SEND_ENABLED", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "CHANNEL_TEST_ALLOWLIST", "CALLS_ENABLED", "CALLS_MODE", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "CRON_SECRET", "PUBLIC_APP_URL"];
afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  resetEnvCache();
});
const setEnv = (v: Record<string, string>) => {
  Object.assign(process.env, v);
  resetEnvCache();
};

// ---- scripted model: each step returns content blocks; the stub records what it was sent.
type Step = (params: Anthropic.Beta.MessageCreateParamsNonStreaming) => { content: unknown[]; stop_reason: string };
function scripted(steps: Step[], seen: Anthropic.Beta.MessageCreateParamsNonStreaming[] = []): CreateMessage {
  let i = 0;
  return async (params) => {
    seen.push(JSON.parse(JSON.stringify(params)));
    const step = steps[Math.min(i++, steps.length - 1)];
    const r = step(params);
    return { id: `msg_${i}`, type: "message", role: "assistant", model: "stub", content: r.content, stop_reason: r.stop_reason, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } } as unknown as Anthropic.Beta.BetaMessage;
  };
}
const toolUse = (name: string, input: unknown, id = `tu_${name}_${seq++}`) => ({ type: "tool_use", id, name, input });
const text = (t: string) => ({ type: "text", text: t });
const lastToolResults = (p: Anthropic.Beta.MessageCreateParamsNonStreaming) => {
  const last = p.messages.at(-1)!;
  return (Array.isArray(last.content) ? last.content : []) as { type: string; content: string; is_error?: boolean }[];
};

beforeAll(async () => {
  owner = await createVerifiedUser("agent-owner");
  other = await createVerifiedUser("agent-other");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Agent owner" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  otherWs = (await createPersonalWorkspace({ userId: other.id, displayName: "Agent other" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  otherCtx = (await resolveWorkspaceAccess(other.id, otherWs))!;
  cashId = (await createAccount(ctx, { kind: "cash_wallet", name: "Cash", currency: "AED" })).id;
  const cats = await listCategories(ctx);
  foodId = cats.find((c) => c.kind === "expense")!.id;
  otherFoodId = (await listCategories(otherCtx)).find((c) => c.kind === "expense")!.id;
});

describe("AI agent", () => {
  it("without a provider key answers with the basic assistant and says so", async () => {
    const r = await runAgent(ctx, [{ role: "user", text: "كم صرفت هذا الشهر؟" }], "ar", { createMessage: null });
    expect(r).toMatchObject({ mode: "basic", degraded: "unavailable", actions: [] });
    expect(r.reply).toContain("المرحّلة");
  });

  it("answers from read tools with sources and writes nothing", async () => {
    const seen: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
    const before = (await getDb().select().from(captureDrafts).where(eq(captureDrafts.tenantId, ws))).length;
    const r = await runAgent(ctx, [{ role: "user", text: "كم صرفت هذا الشهر؟" }], "ar", {
      createMessage: scripted([() => ({ content: [toolUse("get_summary", { from: "2026-12-01", to: "2026-12-06" })], stop_reason: "tool_use" }), (p) => ({ content: [text(`النتيجة: ${lastToolResults(p)[0].content.includes('"expense":"0.00"') ? "0" : "?"}`)], stop_reason: "end_turn" })], seen),
      now: new Date("2026-12-06T10:00:00Z"),
    });
    expect(r.mode).toBe("ai");
    expect(r.reply).toBe("النتيجة: 0");
    expect(r.sources[0].tool).toBe("get_summary");
    // Workspace context goes to the model as data, the static prompt is cached, adaptive model defaults, fallbacks on.
    expect(seen[0].system).toHaveLength(2);
    expect(JSON.stringify(seen[0].system)).toContain(cashId);
    expect(seen[0]).toMatchObject({ fallbacks: "default", output_config: { effort: "medium" } });
    expect((await getDb().select().from(captureDrafts).where(eq(captureDrafts.tenantId, ws))).length).toBe(before);
  });

  it("a proposal creates nothing until confirmed; confirm runs once; cancel blocks", async () => {
    const r = await runAgent(ctx, [{ role: "user", text: "سجل ٤٥ درهم غداء اليوم كاش" }], "ar", {
      createMessage: scripted([
        () => ({ content: [toolUse("propose_transactions", { items: [{ kind: "expense", amount: "45", currency: "AED", date: "2026-12-06", categoryId: foodId, accountId: cashId, description: "غداء" }] })], stop_reason: "tool_use" }),
        () => ({ content: [text("جهزت لك العملية، أكدها من البطاقة.")], stop_reason: "end_turn" }),
      ]),
    });
    expect(r.actions).toHaveLength(1);
    expect(r.actions[0].summary[0]).toContain("45");
    const draftsBefore = (await listDrafts(ctx)).length;
    expect(draftsBefore).toBe(0);
    const a1 = await decideAgentAction(ctx, r.actions[0].id, "confirm");
    expect(a1.status).toBe("confirmed");
    expect(await listDrafts(ctx)).toHaveLength(1);
    const again = await decideAgentAction(ctx, r.actions[0].id, "confirm");
    expect(again.status).toBe("confirmed");
    expect(await listDrafts(ctx)).toHaveLength(1); // still one: confirm is idempotent
    // Another user cannot see or decide this action.
    await expect(decideAgentAction(otherCtx, r.actions[0].id, "confirm")).rejects.toMatchObject({ status: 404 });

    const r2 = await runAgent(ctx, [{ role: "user", text: "ميزانية" }], "ar", {
      createMessage: scripted([() => ({ content: [toolUse("propose_budget", { categoryId: foodId, month: "2026-12", amount: "1500" })], stop_reason: "tool_use" }), () => ({ content: [text("ok")], stop_reason: "end_turn" })]),
    });
    await decideAgentAction(ctx, r2.actions[0].id, "cancel");
    await expect(decideAgentAction(ctx, r2.actions[0].id, "confirm")).rejects.toMatchObject({ status: 409 });
  });

  it("confirm and post creates a posted transaction counted in reports", async () => {
    const r = await runAgent(ctx, [{ role: "user", text: "x" }], "ar", {
      createMessage: scripted([
        () => ({ content: [toolUse("propose_transactions", { items: [{ kind: "expense", amount: "20", currency: "AED", date: "2026-12-05", categoryId: foodId, accountId: cashId, description: "قهوة" }] })], stop_reason: "tool_use" }),
        () => ({ content: [text("ok")], stop_reason: "end_turn" }),
      ]),
    });
    await decideAgentAction(ctx, r.actions[0].id, "confirm", { post: true });
    const s = await periodSummary(ctx, "2026-12-05", "2026-12-05");
    expect(s.expenseMinor).toBe(2000n);
  });

  it("rejects ids from another workspace and unknown tools; no proposal is stored", async () => {
    const seen: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
    const count = async () => (await getDb().select().from(aiPendingActions).where(eq(aiPendingActions.userId, owner.id))).length;
    const before = await count();
    await runAgent(ctx, [{ role: "user", text: "x" }], "ar", {
      createMessage: scripted(
        [
          () => ({ content: [toolUse("propose_transactions", { items: [{ kind: "expense", amount: "10", currency: "AED", date: "2026-12-06", categoryId: otherFoodId, accountId: cashId, description: "x" }] }), toolUse("delete_everything", {})], stop_reason: "tool_use" }),
          () => ({ content: [text("لم أتمكن")], stop_reason: "end_turn" }),
        ],
        seen,
      ),
    });
    const results = lastToolResults(seen[1]);
    expect(results.every((x) => x.is_error)).toBe(true);
    expect(results[0].content).toContain("not a expense category of this workspace");
    expect(await count()).toBe(before);
  });

  it("enforces permissions at the tool layer", async () => {
    const limited: WorkspaceContext = { ...ctx, permissions: new Set(["workspace:read", "accounts:read", "categories:read", "transactions:write"]) };
    const seen: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
    await runAgent(limited, [{ role: "user", text: "x" }], "ar", {
      createMessage: scripted([() => ({ content: [toolUse("get_summary", { from: "2026-12-01", to: "2026-12-06" }), toolUse("propose_budget", { categoryId: foodId, month: "2026-12", amount: "100" })], stop_reason: "tool_use" }), () => ({ content: [text("no")], stop_reason: "end_turn" })], seen),
    });
    const results = lastToolResults(seen[1]);
    expect(results[0]).toMatchObject({ is_error: true });
    expect(results[0].content).toContain("reports:read");
    expect(results[1].content).toContain("budgets:write");
  });

  it("restricted tool sets refuse other tools", async () => {
    const seen: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
    await runAgent(ctx, [{ role: "user", text: "x" }], "ar", {
      allowedTools: ["propose_transactions"],
      createMessage: scripted([() => ({ content: [toolUse("get_accounts", {})], stop_reason: "tool_use" }), () => ({ content: [text("ok")], stop_reason: "end_turn" })], seen),
    });
    expect(seen[0].tools).toHaveLength(1);
    expect(lastToolResults(seen[1])[0]).toMatchObject({ is_error: true });
  });

  it("provider failure degrades to the basic assistant and posts nothing", async () => {
    const r = await runAgent(ctx, [{ role: "user", text: "كم صرفت هذا الشهر؟" }], "ar", {
      createMessage: async () => {
        throw new Error("timeout");
      },
    });
    expect(r).toMatchObject({ mode: "basic", degraded: "error" });
  });

  it("daily limit falls back to the basic assistant", async () => {
    setEnv({ AI_DAILY_REQUEST_LIMIT: "1" });
    const u = await createVerifiedUser("agent-limit");
    const w = (await createPersonalWorkspace({ userId: u.id, displayName: "L" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
    const c = (await resolveWorkspaceAccess(u.id, w))!;
    const model = scripted([() => ({ content: [text("hi")], stop_reason: "end_turn" })]);
    expect((await runAgent(c, [{ role: "user", text: "hi" }], "ar", { createMessage: model })).mode).toBe("ai");
    expect(await runAgent(c, [{ role: "user", text: "hi" }], "ar", { createMessage: model })).toMatchObject({ mode: "basic", degraded: "limit" });
  });

  it("an expired proposal cannot run", async () => {
    const r = await runAgent(ctx, [{ role: "user", text: "x" }], "ar", {
      createMessage: scripted([() => ({ content: [toolUse("propose_budget", { categoryId: foodId, month: "2027-01", amount: "900" })], stop_reason: "tool_use" }), () => ({ content: [text("ok")], stop_reason: "end_turn" })]),
    });
    await expect(decideAgentAction(ctx, r.actions[0].id, "confirm", { now: new Date(Date.now() + 31 * 60 * 1000) })).rejects.toMatchObject({ status: 409 });
  });
});

describe("WhatsApp: buttons, AI proposals, opt-in summaries, service window", () => {
  let identityId: string;
  beforeAll(async () => {
    const ch = await createLinkChallenge(owner.id, PHONE);
    await simulateInbound({ from: PHONE, id: mid(), type: "text", body: ch.message });
    await updateIdentityPrefs(owner.id, { defaultTenantId: ws, allowPreviews: true });
    identityId = (await getDb().select().from(whatsappIdentities).where(and(eq(whatsappIdentities.userId, owner.id))))[0].id;
  });

  it("a complete draft gets Post/Cancel buttons; Post posts once; a replayed tap does nothing more", async () => {
    const r = await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "٣٠ درهم غداء كاش" });
    expect(r.outcomes).toEqual(["drafts_created"]);
    const [draft] = (await listDrafts(ctx)).filter((d) => d.channel === "whatsapp_text");
    expect(draft).toBeTruthy();
    const tapId = mid();
    expect((await simulateInbound({ from: PHONE, id: tapId, type: "interactive", buttonId: `post:${draft.id}` })).outcomes).toEqual(["drafts_posted"]);
    expect((await simulateInbound({ from: PHONE, id: tapId, type: "interactive", buttonId: `post:${draft.id}` })).outcomes).toEqual(["duplicate"]);
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "interactive", buttonId: `post:${draft.id}` })).outcomes).toEqual(["button_expired"]);
  });

  it("Cancel discards, and a button with someone else's draft id is ignored", async () => {
    await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "١٢ درهم قهوة كاش" });
    const [draft] = (await listDrafts(ctx)).filter((d) => d.channel === "whatsapp_text");
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "interactive", buttonId: `discard:${draft.id}` })).outcomes).toEqual(["drafts_discarded"]);
    const [foreign] = await getDb().insert(captureDrafts).values({ tenantId: otherWs, createdByUserId: other.id, channel: "whatsapp_text", kind: "expense", status: "draft" }).returning();
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "interactive", buttonId: `post:${foreign.id}` })).outcomes).toEqual(["button_expired"]);
    expect((await getDb().select().from(captureDrafts).where(eq(captureDrafts.id, foreign.id)))[0].status).toBe("draft");
  });

  it("text the parser cannot read goes to the AI agent (proposals only) and the Confirm button saves drafts", async () => {
    const seen: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
    const model = scripted(
      [
        () => ({ content: [toolUse("propose_transactions", { items: [{ kind: "expense", amount: "18", currency: "AED", date: "2026-12-06", categoryId: foodId, accountId: cashId, description: "شاي كرك" }] })], stop_reason: "tool_use" }),
        () => ({ content: [text("جهزت مسودة شاي كرك.")], stop_reason: "end_turn" }),
      ],
      seen,
    );
    const r = await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "سجل لي الكرك اللي شربته الصبح بنفس سعر أمس" }, { deps: { createMessage: model } });
    expect(r.outcomes).toEqual(["ai_proposal"]);
    // Without the figures opt-in the WhatsApp agent has no read tools that return totals.
    expect(seen[0].tools!.map((t) => (t as { name: string }).name)).not.toContain("get_summary");
    const [action] = await getDb().select().from(aiPendingActions).where(eq(aiPendingActions.userId, owner.id)).orderBy(aiPendingActions.createdAt);
    const pending = (await getDb().select().from(aiPendingActions).where(and(eq(aiPendingActions.userId, owner.id), eq(aiPendingActions.status, "pending")))).at(-1)!;
    void action;
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "interactive", buttonId: `act:${pending.id}` })).outcomes).toEqual(["action_confirmed"]);
    expect((await listDrafts(ctx)).some((d) => d.description === "شاي كرك")).toBe(true);
  });

  it("totals over WhatsApp only with the opt-in", async () => {
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "كم صرفت هذا الشهر؟" })).outcomes).toEqual(["summary"]);
    await updateIdentityPrefs(owner.id, { allowSummaries: true });
    expect((await simulateInbound({ from: PHONE, id: mid(), type: "text", body: "كم صرفت هذا الشهر؟" })).outcomes).toEqual(["summary_sent"]);
    await updateIdentityPrefs(owner.id, { allowSummaries: false });
  });

  it("live mode: free-form messages outside the 24h window are blocked; inside they go out with buttons", async () => {
    setEnv({ WHATSAPP_MODE: "live", WHATSAPP_APP_SECRET: "x".repeat(32), WHATSAPP_VERIFY_TOKEN: "y".repeat(32), WHATSAPP_SEND_ENABLED: "true", WHATSAPP_ACCESS_TOKEN: "t".repeat(40), WHATSAPP_PHONE_NUMBER_ID: "1234567890", CHANNEL_TEST_ALLOWLIST: PHONE });
    const bodies: unknown[] = [];
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${seq++}` }] }), { status: 200 });
    }) as unknown as typeof fetch;
    await getDb().update(whatsappIdentities).set({ lastInboundAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(whatsappIdentities.id, identityId));
    expect(await sendWhatsApp(identityId, PHONE, "assistant_reply", "hello", `t:${mid()}`, { fetchImpl: fakeFetch })).toMatchObject({ status: "blocked", errorCode: "outside_service_window" });
    await getDb().update(whatsappIdentities).set({ lastInboundAt: new Date() }).where(eq(whatsappIdentities.id, identityId));
    expect(await sendWhatsApp(identityId, PHONE, "draft_preview", "مسودة", `t:${mid()}`, { fetchImpl: fakeFetch, buttons: [{ id: "post:abc", title: "ترحيل ✅" }] })).toMatchObject({ status: "sent" });
    expect(bodies[0]).toMatchObject({ type: "interactive", interactive: { type: "button", action: { buttons: [{ type: "reply", reply: { id: "post:abc" } }] } } });
    expect(bodies).toHaveLength(1);
  });
});

describe("Web Push", () => {
  it("no device → failed; device → sent; gone endpoint (410) is revoked", async () => {
    const u = await createVerifiedUser("push-user");
    expect(await sendPush(u.id, { title: "t", body: "b", url: "/app" }, async () => ({ statusCode: 201 }))).toMatchObject({ status: "failed", detail: "no_push_device" });
    await savePushSubscription(u.id, { endpoint: "https://push.example.test/abc", keys: { p256dh: "p".repeat(20), auth: "a".repeat(10) } });
    const payloads: string[] = [];
    expect(await sendPush(u.id, { title: "ثراء", body: "تذكير", url: "/app" }, async (_s, p) => (payloads.push(p), { statusCode: 201 }))).toMatchObject({ status: "sent", sent: 1 });
    expect(JSON.parse(payloads[0])).toMatchObject({ title: "ثراء" });
    expect(
      await sendPush(u.id, { title: "t", body: "b", url: "/app" }, async () => {
        throw Object.assign(new Error("gone"), { statusCode: 410 });
      }),
    ).toMatchObject({ status: "failed", detail: "http_410" });
    expect((await getDb().select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, u.id)))[0].revokedAt).not.toBeNull();
    await expect(savePushSubscription(u.id, { endpoint: "http://insecure.example.test/x", keys: { p256dh: "p".repeat(20), auth: "a".repeat(10) } })).rejects.toMatchObject({ status: 400 });
  });

  it("a push reminder without server keys fails with a clear reason (exactly one outcome)", async () => {
    const u = await createVerifiedUser("push-rem");
    const w = (await createPersonalWorkspace({ userId: u.id, displayName: "P" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
    await saveReminderSettings(u.id, { tenantId: w, paused: false, slots: [{ slot: "10:00", enabled: true, channel: "push" }] });
    const at = new Date("2026-12-07T06:05:00Z"); // 10:05 Dubai
    const created = (await runDueReminders(at)).filter((c) => c.userId === u.id);
    expect(created).toEqual([{ userId: u.id, slot: "10:00", outcome: "failed", detail: "push_not_configured" }]);
    expect((await runDueReminders(at)).filter((c) => c.userId === u.id)).toEqual([]);
  });
});

describe("Reminder calls (Twilio, with a stubbed HTTP client)", () => {
  const TWILIO = { CALLS_ENABLED: "true", CALLS_MODE: "live", TWILIO_ACCOUNT_SID: `AC${"a".repeat(32)}`, TWILIO_AUTH_TOKEN: "test-auth-token-0123456789", TWILIO_FROM_NUMBER: "+15005550006", CHANNEL_TEST_ALLOWLIST: PHONE, PUBLIC_APP_URL: "https://tharaa.example.test/thraa" };

  it("signature: valid passes, tampered fails", () => {
    setEnv(TWILIO);
    const url = callbackUrl("voice", { s: "00000000-0000-0000-0000-000000000000" });
    expect(url).toBe("https://tharaa.example.test/thraa/api/calls/twilio/voice?s=00000000-0000-0000-0000-000000000000");
    const params = { CallSid: "CA1", From: "+15005550006", AnsweredBy: "human" };
    const sig = twilioSignature(TWILIO.TWILIO_AUTH_TOKEN, url, params);
    expect(verifyTwilio(url, params, sig)).toBe(true);
    expect(verifyTwilio(url, { ...params, AnsweredBy: "machine_start" }, sig)).toBe(false);
  });

  it("a forged callback is rejected by the route", async () => {
    setEnv(TWILIO);
    const res = await twilioVoicePost(new Request("https://tharaa.example.test/api/calls/twilio/voice?s=00000000-0000-0000-0000-000000000000", { method: "POST", body: new URLSearchParams({ CallSid: "CA1" }), headers: { "x-twilio-signature": "forged" } }));
    expect(res.status).toBe(403);
  });

  it("places the call, speaks Gulf Arabic, turns the spoken answer into a DRAFT, and closes the reminder once", async () => {
    setEnv(TWILIO);
    const [run] = await getDb().insert(reminderRuns).values({ userId: owner.id, slot: "22:00", localDate: "2026-12-06", scheduledFor: new Date(), channel: "call", mode: "live", outcome: "sent" }).returning();
    await saveReminderSettings(owner.id, { tenantId: ws, paused: false, slots: [] });
    const calls: { url: string; body: string }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      return new Response(JSON.stringify({ sid: "CA" + "b".repeat(32) }), { status: 201 });
    }) as unknown as typeof fetch;
    expect(await placeReminderCall(owner.id, PHONE, run.id, fakeFetch)).toEqual({ outcome: "sent", detail: "call_placed" });
    const body = new URLSearchParams(calls[0].body);
    expect(body.get("To")).toBe(PHONE);
    expect(body.get("MachineDetection")).toBe("Enable");
    const [session] = await getDb().select().from(callSessions).where(eq(callSessions.reminderRunId, run.id));
    const twiml = await voiceTwiml(session.id, "human");
    expect(twiml).toContain('<Gather input="speech" language="ar-AE"');
    expect(twiml).toContain("Polly.Hala-Neural");
    expect(twiml).not.toMatch(/\d+\s*(درهم|AED)/);
    const draftsBefore = (await listDrafts(ctx)).length;
    const bye = await gatherTwiml(session.id, "صرفت خمسة وعشرين درهم قهوة");
    expect(bye).toContain("مسودة");
    expect((await listDrafts(ctx)).length).toBe(draftsBefore + 1);
    expect((await getDb().select().from(reminderRuns).where(eq(reminderRuns.id, run.id)))[0]).toMatchObject({ outcome: "answered" });
    await handleCallStatus(session.id, "completed", "human");
    expect((await getDb().select().from(reminderRuns).where(eq(reminderRuns.id, run.id)))[0]).toMatchObject({ outcome: "answered" });
  });

  it("voicemail hears the neutral line only and the reminder is no_answer", async () => {
    setEnv(TWILIO);
    const [run] = await getDb().insert(reminderRuns).values({ userId: owner.id, slot: "15:00", localDate: "2026-12-06", scheduledFor: new Date(), channel: "call", mode: "live", outcome: "sent" }).returning();
    const fakeFetch = (async () => new Response(JSON.stringify({ sid: "CA" + "c".repeat(32) }), { status: 201 })) as unknown as typeof fetch;
    await placeReminderCall(owner.id, PHONE, run.id, fakeFetch);
    const [session] = await getDb().select().from(callSessions).where(eq(callSessions.reminderRunId, run.id));
    const twiml = await voiceTwiml(session.id, "machine_end_beep");
    expect(twiml).not.toContain("<Gather");
    await handleCallStatus(session.id, "completed", "machine_end_beep");
    expect((await getDb().select().from(reminderRuns).where(eq(reminderRuns.id, run.id)))[0]).toMatchObject({ outcome: "no_answer", detail: "voicemail_no_disclosure" });
  });

  it("a number outside the allowlist is never dialled", async () => {
    setEnv({ ...TWILIO, CHANNEL_TEST_ALLOWLIST: "+971500000999" });
    let dialled = false;
    const r = await placeReminderCall(owner.id, PHONE, null, (async () => {
      dialled = true;
      return new Response("{}");
    }) as unknown as typeof fetch);
    expect(r).toEqual({ outcome: "failed", detail: "number_not_allowlisted" });
    expect(dialled).toBe(false);
  });
});

describe("Hosted scheduler route", () => {
  it("refuses without the bearer secret and runs with it", async () => {
    expect((await cronGet(new Request("http://localhost/api/cron/reminders"))).status).toBe(403);
    setEnv({ CRON_SECRET: "cron-secret-0123456789abcdef" });
    expect((await cronGet(new Request("http://localhost/api/cron/reminders", { headers: { authorization: "Bearer wrong-secret-0123456789abcd" } }))).status).toBe(403);
    const ok = await cronGet(new Request("http://localhost/api/cron/reminders", { headers: { authorization: "Bearer cron-secret-0123456789abcdef" } }));
    expect(ok.status).toBe(200);
  });
});

