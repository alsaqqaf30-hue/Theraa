import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { totp } from "../tests/helpers/totp";
import { newEmail, PASSWORD, registerVerifiedWithPersonal, SHOTS } from "./helpers";

/**
 * M25-F03 two-step sign-in, M25-F12 export and M25-F11 deletion against the production build.
 * The authenticator app is stood in for by computing the RFC 6238 code from the shown key.
 */
test("two-step sign-in: turn on with a scanned key, sign out, password then code signs in", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  const email = newEmail("mfa-e2e");
  await registerVerifiedWithPersonal(page, "مستخدم الرمز", email);
  await page.goto("/app/settings");
  await expect(page.getByTestId("tf-state")).toContainText("غير مفعّل");
  await page.getByTestId("tf-password").fill(PASSWORD);
  await page.getByTestId("tf-enable").click();
  await expect(page.getByTestId("tf-setup")).toBeVisible();
  const secret = (await page.getByTestId("tf-secret").textContent())!.trim();
  await expect(page.getByTestId("tf-backup").locator("li")).toHaveCount(10);
  await page.screenshot({ path: `${SHOTS}/m25-03-two-factor-setup-ar.png`, fullPage: true });
  await page.getByTestId("tf-verify-code").fill(totp(secret));
  await page.getByTestId("tf-verify").click();
  await expect(page.getByTestId("tf-state")).toContainText("مفعّل");

  await context.clearCookies();
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.locator("form button[type=submit]").click();
  await expect(page.getByTestId("tf-step")).toBeVisible();
  await page.getByTestId("tf-code").fill("000000");
  await page.getByTestId("tf-submit").click();
  await expect(page.getByTestId("tf-error")).toBeVisible();
  await page.getByTestId("tf-code").fill(totp(secret));
  await page.getByTestId("tf-submit").click();
  await page.waitForURL(/\/app(\/|$)/);
  await context.close();
});

test("privacy: export downloads only my data; deletion is scheduled with a 7-day grace and can be cancelled", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  const email = newEmail("privacy-e2e");
  const ws = await registerVerifiedWithPersonal(page, "مستخدم الخصوصية", email);
  await page.goto("/app/settings");
  await page.getByTestId("settings-privacy").click();
  await expect(page.getByTestId("pv-stepup")).toContainText("دخولك حديث");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("pv-export-submit").click()]);
  const data = JSON.parse(readFileSync((await download.path())!, "utf8"));
  expect(data.format).toBe("tharaa-export");
  expect(data.workspaces.map((w: { id: string }) => w.id)).toEqual([ws]);
  expect(JSON.stringify(data)).not.toMatch(/"(password|token)"/);
  await expect(page.getByTestId("pv-purge")).toHaveCount(1);
  await page.getByTestId("pv-confirm").fill(email);
  await page.getByTestId("pv-delete-submit").click();
  await expect(page.getByTestId("pv-pending")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/m25-11-privacy-ar.png`, fullPage: true });
  await page.getByTestId("pv-cancel").click();
  await expect(page.getByTestId("pv-delete-submit")).toBeVisible();
  await context.close();
});
