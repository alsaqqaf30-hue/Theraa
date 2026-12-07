import { expect, test } from "@playwright/test";
import { newEmail, registerVerifiedWithPersonal, SHOTS } from "./helpers";

/**
 * M25-F04 passkeys against the production build, with Chromium's virtual WebAuthn authenticator
 * (CDP) standing in for the device's fingerprint/face sensor. The server side (Better Auth passkey
 * plugin, challenge, signature and counter checks) is the real one.
 */
test("passkey: enrol in Settings, sign out, sign back in with the passkey; password stays as fallback", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await registerVerifiedWithPersonal(page, "مستخدم المفتاح", newEmail("passkey-e2e"));
  await page.goto("/app/settings");
  await expect(page.getByTestId("passkey-none")).toBeVisible();
  await page.getByTestId("passkey-name").fill("لابتوب الاختبار");
  await page.getByTestId("passkey-add").click();
  await expect(page.getByTestId("passkey-msg")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("passkey-item")).toHaveCount(1);
  await expect(page.getByTestId("passkey-item")).toContainText("لابتوب الاختبار");
  await page.screenshot({ path: `${SHOTS}/m25-04-passkeys-ar.png`, fullPage: true });

  await context.clearCookies();
  await page.goto("/login");
  await expect(page.locator("#password")).toBeVisible(); // password fallback still there
  await page.getByTestId("passkey-signin").click();
  await page.waitForURL(/\/app(\/|$)/);
  await page.goto("/app/settings");
  await expect(page.getByTestId("passkey-item")).toHaveCount(1);
  await context.close();
});

test("passkey: a browser without WebAuthn sees the password-only note", async ({ browser }) => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    // Simulate an unsupported device.
    Object.defineProperty(window, "PublicKeyCredential", { value: undefined, configurable: true });
  });
  const page = await context.newPage();
  await page.goto("/login");
  await expect(page.getByTestId("passkey-unsupported")).toBeVisible();
  await expect(page.getByTestId("passkey-signin")).toHaveCount(0);
  await context.close();
});
