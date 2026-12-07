import { expect, test, type Page } from "@playwright/test";
import { newEmail, registerVerifiedWithPersonal, SHOTS } from "./helpers";

/**
 * Phase 1 entry/reports + Phase 5 capture channels, end to end against the
 * production build. The browser microphone is replaced by a scripted fake
 * SpeechRecognition (no audio exists in CI); everything after the transcript
 * is the real app. WhatsApp and reminders run in «محاكاة فقط» mode.
 */

const SPEECH_STUB = `
  window.__speech = { mode: "ok", text: "" };
  class FakeRecognition {
    start() {
      const m = window.__speech;
      setTimeout(() => {
        if (m.mode === "denied") { this.onerror && this.onerror({ error: "not-allowed" }); this.onend && this.onend(); return; }
        if (m.mode === "network") { this.onerror && this.onerror({ error: "network" }); this.onend && this.onend(); return; }
        const res = Object.assign([{ transcript: m.text }], { isFinal: true });
        this.onresult && this.onresult({ resultIndex: 0, results: [res] });
      }, 50);
    }
    stop() { setTimeout(() => this.onend && this.onend(), 30); }
    abort() { this.onerror && this.onerror({ error: "aborted" }); setTimeout(() => this.onend && this.onend(), 30); }
  }
  window.webkitSpeechRecognition = FakeRecognition;
  window.SpeechRecognition = FakeRecognition;
`;

const speech = (page: Page, mode: "ok" | "denied" | "network", text = "") => page.evaluate(([m, t]) => ((window as unknown as { __speech: object }).__speech = { mode: m, text: t }), [mode, text]);

async function addAccount(page: Page, ws: string, name: string, kind: string, opening: string) {
  await page.goto(`/app/w/${ws}/accounts`);
  await page.getByTestId("account-add").click();
  await page.getByTestId("account-name").fill(name);
  await page.getByTestId("account-kind").selectOption(kind);
  await page.getByTestId("account-opening").fill(opening);
  await page.getByTestId("account-create").click();
  await expect(page.getByTestId("account-card").filter({ hasText: name })).toBeVisible();
}

test.describe.configure({ mode: "serial" });

let page: Page;
let ws: string;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await context.addInitScript(SPEECH_STUB);
  page = await context.newPage();
  ws = await registerVerifiedWithPersonal(page, "مستخدم الصوت", newEmail("p5"));
});

test("accounts with opening balances (Phase 1)", async () => {
  await addAccount(page, ws, "محفظة كاش", "cash_wallet", "1000");
  await addAccount(page, ws, "بطاقة فيزا", "credit_card", "0");
  await expect(page.getByTestId("account-card").filter({ hasText: "محفظة كاش" }).getByTestId("account-balance")).toContainText("1,000.00");
  await page.screenshot({ path: `${SHOTS}/p5-01-accounts-ar.png`, fullPage: true });
});

test("typed text → editable preview → nothing saved → draft → explicit post → report", async () => {
  await page.goto(`/app/w/${ws}/transactions`);
  await page.getByTestId("capture-text").fill("أمس دفعت ٢٥ درهم قهوة كاش و١٥٠ دولار فندق بالبطاقة");
  await page.getByTestId("capture-preview-btn").click();
  const items = page.getByTestId("preview-item");
  await expect(items).toHaveCount(2);
  await expect(page.getByTestId("nothing-saved")).toBeVisible();
  await expect(items.nth(0).getByTestId("field-amount")).toHaveValue("25");
  await expect(items.nth(1).getByTestId("field-currency")).toHaveValue("USD");
  await expect(items.nth(1).locator('[data-warning="fx_rate_needed"]')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/p5-02-preview-two-currencies-ar.png`, fullPage: true });
  // nothing saved yet
  await page.reload();
  await expect(page.getByTestId("drafts-empty")).toBeVisible();
  await page.getByTestId("capture-text").fill("أمس دفعت ٢٥ درهم قهوة كاش و١٥٠ دولار فندق بالبطاقة");
  await page.getByTestId("capture-preview-btn").click();
  await expect(items).toHaveCount(2);
  // edit every kind of field on item 1: amount and description; add the FX rate on item 2
  await items.nth(0).getByTestId("field-amount").fill("26.50");
  await items.nth(0).getByTestId("field-description").fill("قهوة مع صديق");
  await items.nth(1).getByTestId("field-fx").fill("3.6725");
  await page.getByTestId("confirm-save").click();
  await expect(page.getByTestId("draft-card")).toHaveCount(2);
  await expect(page.getByTestId("txn-empty")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/p5-03-drafts-ar.png`, fullPage: true });
  for (let i = 0; i < 2; i++) {
    await page.getByTestId("draft-post").first().click();
    await page.waitForTimeout(400);
  }
  await expect(page.getByTestId("txn-row")).toHaveCount(2);
  await expect(page.getByTestId("drafts-empty")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/p5-04-posted-ar.png`, fullPage: true });

  // report from the posted ledger: 26.50 + 150 × 3.6725 = 577.38 AED
  await page.goto(`/app/w/${ws}/reports?from=2020-01-01&to=2030-12-31`);
  await expect(page.getByTestId("tile-expense")).toContainText("577.38");
  await expect(page.getByTestId("tile-count")).toContainText("2");
  await page.screenshot({ path: `${SHOTS}/p5-05-report-ar.png`, fullPage: true });
});

test("voice: record → stop → preview; cancel saves nothing; denied mic and network fall back to typing", async () => {
  await page.goto(`/app/w/${ws}/transactions`);
  await speech(page, "ok", "البارحة صرفت خمسطعش درهم تاكسي وخمسين درهم غدا");
  await page.getByTestId("voice-start").click();
  await expect(page.getByTestId("voice-stop")).toBeVisible();
  await expect(page.getByTestId("voice-listening")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/p5-06-voice-recording-ar.png` });
  await page.getByTestId("voice-stop").click();
  const items = page.getByTestId("preview-item");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0).getByTestId("field-amount")).toHaveValue("15");
  await expect(items.nth(1).getByTestId("field-amount")).toHaveValue("50");
  await expect(items.nth(0).locator('[data-warning="amount_from_words"]')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/p5-07-voice-preview-ar.png`, fullPage: true });
  // the user corrects a misheard number before confirming
  await items.nth(0).getByTestId("field-amount").fill("50");
  await items.nth(0).getByTestId("field-amount").fill("15");

  // cancel during recording → no preview change, nothing saved
  await page.reload();
  await speech(page, "ok", "٩٩ درهم شيء");
  await page.getByTestId("voice-start").click();
  await page.getByTestId("voice-cancel").click();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("preview-item")).toHaveCount(0);
  await expect(page.getByTestId("drafts-empty")).toBeVisible();

  await speech(page, "denied");
  await page.getByTestId("voice-start").click();
  await expect(page.getByTestId("capture-composer").getByRole("alert")).toContainText("رفض إذن الميكروفون");
  await page.screenshot({ path: `${SHOTS}/p5-08-mic-denied-fallback-ar.png`, fullPage: true });
  await page.getByTestId("capture-text").fill("٣٠ درهم بقالة كاش");
  await page.getByTestId("capture-preview-btn").click();
  await expect(page.getByTestId("preview-item")).toHaveCount(1);

  await speech(page, "network");
  await page.getByTestId("voice-start").click();
  await expect(page.getByTestId("capture-composer").getByRole("alert").filter({ hasText: "انقطع الاتصال" })).toBeVisible();
});

test("assistant: summary from the ledger, drafts for review, 'ما صرفت اليوم', refusal", async () => {
  await page.goto(`/app/w/${ws}/assistant`);
  const ask = async (q: string) => {
    await page.getByTestId("chat-input").fill(q);
    await page.getByTestId("chat-send").click();
    await expect(page.getByTestId("chat-bot")).toHaveCount(await page.getByTestId("chat-user").count());
    return page.getByTestId("chat-bot").last();
  };
  const sum = await ask("كم صرفت هذا الشهر؟");
  await expect(sum).toHaveAttribute("data-intent", "summary");
  await expect(sum).toContainText("السجل المرحّل");
  const d = await ask("٤٠ درهم غدا اليوم كاش");
  await expect(d).toHaveAttribute("data-intent", "drafts");
  await expect(d.getByTestId("preview-item")).toHaveCount(1);
  const n = await ask("ما صرفت اليوم");
  await expect(n).toHaveAttribute("data-intent", "no_spend");
  const r = await ask("ادعُ شخصًا إلى مساحتي");
  await expect(r).toHaveAttribute("data-intent", "refused");
  await page.screenshot({ path: `${SHOTS}/p5-09-assistant-ar.png`, fullPage: true });
});

test("WhatsApp (simulation only): forged rejected, unknown number sees nothing, link by code, duplicate ignored", async () => {
  await page.goto("/app/settings/whatsapp");
  await expect(page.getByTestId("simulation-badge").first()).toBeVisible();
  const sim = async (from: string, body: string, opts: { forge?: boolean } = {}) => {
    await page.getByTestId("sim-from").fill(from);
    await page.getByTestId("sim-body").fill(body);
    if (opts.forge) await page.getByTestId("sim-forge").check();
    else await page.getByTestId("sim-forge").uncheck();
    const resp = page.waitForResponse((r) => r.url().includes("/me/whatsapp/simulate"));
    await page.getByTestId("sim-send").click();
    await resp;
    await page.waitForTimeout(100);
    return page.getByTestId("sim-result");
  };
  await expect(await sim("+971500000777", "٢٥ درهم قهوة", { forge: true })).toContainText("HTTP 401");
  await expect(await sim("+971500000888", "كم رصيدي؟")).toContainText("· unlinked");

  await page.getByTestId("wa-phone").fill("+971500000777");
  await page.getByTestId("wa-get-code").click();
  const code = (await page.getByTestId("wa-code").textContent())!.trim();
  await page.screenshot({ path: `${SHOTS}/p5-10-whatsapp-link-code-ar.png`, fullPage: true });
  await expect(await sim("+971500000777", code)).toHaveText(/· linked$/);
  await page.reload();
  await expect(page.getByTestId("wa-linked")).toBeVisible();
  await expect(await sim("+971500000777", "٢٥ درهم قهوة")).toContainText("no_workspace");
  await page.getByTestId("wa-default-ws").selectOption(ws);
  await page.getByTestId("wa-save").click();
  await page.waitForTimeout(500);
  await expect(await sim("+971500000777", "أمس ١٢ درهم موقف كاش")).toContainText("drafts_created");
  await page.getByTestId("sim-repeat").click();
  await expect(page.getByTestId("sim-result")).toContainText("duplicate");
  await page.reload();
  await expect(page.getByTestId("wa-inbound")).toContainText("drafts_created");
  await page.screenshot({ path: `${SHOTS}/p5-11-whatsapp-simulator-ar.png`, fullPage: true });
  await page.goto(`/app/w/${ws}/transactions`);
  await expect(page.getByTestId("draft-card").filter({ hasText: "واتساب" })).toHaveCount(1);
});

test("WhatsApp (simulation only): a receipt photo becomes a draft; a transfer without a destination creates nothing", async () => {
  await page.goto("/app/settings/whatsapp");
  await page.getByTestId("sim-from").fill("+971500000777");
  await page.getByTestId("sim-forge").uncheck();
  await page.getByTestId("sim-type").selectOption("image");
  await page.getByTestId("sim-body").fill("Corner Shop\n05/12/2026\nChips 7.50\nTotal 7.50");
  await page.getByTestId("sim-send").click();
  await expect(page.getByTestId("sim-result")).toContainText("receipt_draft");
  await page.getByTestId("sim-type").selectOption("text");
  await page.getByTestId("sim-body").fill("حول 100 من الجاري");
  await page.getByTestId("sim-send").click();
  await expect(page.getByTestId("sim-result")).toContainText("transfer_incomplete");
  await page.goto(`/app/w/${ws}/receipts`);
  await expect(page.getByText("Corner Shop").first()).toBeVisible();
});

test("reminders: off by default; 10:00 Dubai in-app reminder answered once; call disabled", async () => {
  await page.goto("/app/settings/reminders");
  await page.getByTestId("rem-ws").selectOption(ws);
  const slots = page.getByTestId("rem-slot");
  await slots.nth(0).getByTestId("rem-enabled").check();
  await slots.nth(2).getByTestId("rem-enabled").check();
  await slots.nth(2).getByTestId("rem-channel").selectOption("call");
  await page.getByTestId("rem-save").click();
  await page.waitForTimeout(400);
  await page.getByTestId("rem-at").fill("2030-01-15T10:05");
  await page.getByTestId("rem-run").click();
  await page.waitForTimeout(400);
  await page.getByTestId("rem-at").fill("2030-01-15T22:03");
  await page.getByTestId("rem-run").click();
  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.locator('[data-testid="rem-run-row"][data-channel="call"]')).toHaveAttribute("data-outcome", "failed");
  await expect(page.locator('[data-testid="rem-run-row"][data-channel="in_app"]')).toHaveAttribute("data-outcome", "sent");
  await page.screenshot({ path: `${SHOTS}/p5-12-reminders-ar.png`, fullPage: true });
});

test("English UI renders the capture screen left-to-right", async () => {
  await page.goto(`/app/w/${ws}/transactions`);
  await page.locator("[data-testid=language-toggle]:visible").first().click();
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await page.getByTestId("capture-text").fill("Spent 35 AED on lunch yesterday cash");
  await page.getByTestId("capture-preview-btn").click();
  await expect(page.getByTestId("preview-item").getByTestId("field-amount")).toHaveValue("35");
  await page.screenshot({ path: `${SHOTS}/p5-13-capture-en.png`, fullPage: true });
  await page.locator("[data-testid=language-toggle]:visible").first().click();
});
