import { expect, test } from "@playwright/test";
import { PASSWORD, SHOTS, createBusiness, newEmail, register, registerVerifiedWithPersonal, verificationLink } from "./helpers";

test.describe.configure({ mode: "serial" });

test("protected routes redirect anonymous visitors to sign-in", async ({ page }) => {
  await page.goto("/app");
  await expect(page).toHaveURL(/\/login\?next=%2Fapp/);
  await page.goto("/app/w/00000000-0000-0000-0000-000000000000");
  await expect(page).toHaveURL(/\/login/);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await page.screenshot({ path: `${SHOTS}/01-login-ar-desktop.png` });
});

test("an unverified account cannot sign in; verification activates it (M25-F01)", async ({ page }) => {
  const email = newEmail("unverified");
  await register(page, "مستخدم غير مؤكد", email);
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.locator("form button[type=submit]").click();
  await expect(page.locator("form [role=alert]")).toContainText("تأكيد بريدك");
  await page.goto(await verificationLink(email));
  await expect(page).toHaveURL(/\/app\/onboarding/);
});

test("wrong password shows a clear error", async ({ page }) => {
  await page.goto("/login");
  await page.locator("#email").fill("nobody@example.test");
  await page.locator("#password").fill("Wrong-Password-1");
  await page.locator("form button[type=submit]").click();
  await expect(page.locator("form [role=alert]")).toContainText("غير صحيحة");
});

test("full Phase 1A journey: onboarding, business, switcher, modes, combined, language, theme, logout", async ({ page }) => {
  const email = newEmail("owner");
  await register(page, "ليلى التجريبية", email);
  await page.screenshot({ path: `${SHOTS}/02-check-email-ar.png` });
  await page.goto(await verificationLink(email));
  await expect(page).toHaveURL(/\/app\/onboarding/);
  await page.screenshot({ path: `${SHOTS}/03-onboarding-personal-ar.png`, fullPage: true });
  await page.getByTestId("onboarding-form").locator("button[type=submit]").click();
  await expect(page).toHaveURL(/\/app\/w\//);
  const personalId = page.url().split("/app/w/")[1];

  // Dashboard (M01) is honest: a new workspace shows real zeros and N/A rates, never sample figures.
  const tiles = page.getByTestId("summary-tile");
  await expect(tiles).toHaveCount(5);
  await expect(page.getByTestId("dash-income")).toHaveText("0.00");
  await expect(page.getByTestId("dash-rate")).toHaveText("غير متاح");
  await expect(page.locator("[data-testid=mode-personal]:visible")).toHaveAttribute("aria-current", "page");
  await page.screenshot({ path: `${SHOTS}/04-personal-overview-ar-desktop.png`, fullPage: true });

  // Transactions (built after Checkpoint A, Phase 1 entry) open the capture screen.
  await page.getByRole("link", { name: /المعاملات/ }).first().click();
  await expect(page.getByTestId("transactions-page")).toBeVisible();

  // Categories seeded per workspace (M02-F02).
  await page.goto(`/app/w/${personalId}/categories`);
  await expect(page.getByTestId("categories-expense")).toContainText("دعم الأسرة");
  await expect(page.getByTestId("categories-expense")).toContainText("الصدقات والعطاء");

  // Two businesses (M03-F01).
  const biz1 = await createBusiness(page, "شركة الواحة التجريبية ذ.م.م", "الواحة للتجارة");
  const biz2 = await createBusiness(page, "Synthetic Falcon Services LLC");
  expect(new Set([personalId, biz1, biz2]).size).toBe(3);
  await expect(page.locator("[data-testid=mode-business]:visible")).toHaveAttribute("aria-current", "page");

  // Workspace switcher (M01-F01).
  await page.getByTestId("workspace-switcher").click();
  const menu = page.getByTestId("workspace-menu");
  await expect(menu.getByTestId("switch-business")).toHaveCount(2);
  await page.screenshot({ path: `${SHOTS}/05-workspace-switcher-ar-desktop.png` });
  await menu.getByTestId("switch-personal").click();
  await expect(page).toHaveURL(new RegExp(`/app/w/${personalId}$`));
  await expect(page.getByTestId("workspace-title")).toHaveText("ليلى التجريبية");

  // Combined (M04-F01) and all-businesses scope (M04-F02): lists, never totals.
  await page.locator("[data-testid=mode-combined]:visible").click();
  await expect(page.getByTestId("combined-view")).toBeVisible();
  await expect(page.getByTestId("combined-workspaces").locator("li")).toHaveCount(3);
  await expect(page.getByTestId("combined-figures-notice")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/06-combined-view-ar-desktop.png`, fullPage: true });
  await page.goto("/app/combined?scope=businesses");
  await expect(page.getByTestId("combined-workspaces").locator("li")).toHaveCount(2);

  // Business profile update (M03-F02).
  await page.goto(`/app/w/${biz1}/settings`);
  await page.locator("#tradeLicenseNumber").fill("SYN-2026-001");
  await page.getByTestId("workspace-settings-form").locator("button[type=submit]").click();
  await expect(page.locator("form [role=status]")).toBeVisible();
  await page.reload();
  await expect(page.locator("#tradeLicenseNumber")).toHaveValue("SYN-2026-001");

  // English LTR (M25-F14): direction flips, data preserved.
  await page.goto(`/app/w/${biz1}`);
  await page.locator("[data-testid=language-toggle]:visible").first().click();
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("[data-testid=mode-business]:visible")).toContainText("Business");
  await expect(page.getByTestId("workspace-title")).toHaveText("الواحة للتجارة");
  await page.screenshot({ path: `${SHOTS}/07-business-overview-en-ltr-desktop.png`, fullPage: true });

  // Theme (M25-F17): dark applied and persisted across reload.
  const toggle = page.locator("[data-testid=theme-toggle]:visible").first();
  while ((await toggle.getAttribute("data-theme")) !== "dark") await toggle.click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByTestId("workspace-title")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/08-business-overview-en-dark.png`, fullPage: true });
  // Back to Arabic + light for the rest of the run.
  while ((await toggle.getAttribute("data-theme")) !== "light") await toggle.click();
  await page.locator("[data-testid=language-toggle]:visible").first().click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");

  // Logout (A02) ends the session.
  await page.getByTestId("user-menu").click();
  await page.getByTestId("sign-out").click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto(`/app/w/${personalId}`);
  await expect(page).toHaveURL(/\/login/);
});

test("user B cannot see or change user A's workspace via UI, direct API or guessed IDs (M25-F05)", async ({ browser, page }) => {
  const a = newEmail("tenant-a");
  const aPersonal = await registerVerifiedWithPersonal(page, "Tenant A", a);
  const aBiz = await createBusiness(page, "Tenant A Holdings LLC");

  const ctxB = await browser.newContext();
  const pageB = await ctxB.newPage();
  await registerVerifiedWithPersonal(pageB, "Tenant B", newEmail("tenant-b"));

  for (const id of [aPersonal, aBiz]) {
    // UI: direct URL shows 404, never A's name.
    await pageB.goto(`/app/w/${id}`);
    await expect(pageB.getByTestId("not-found")).toBeVisible();
    await expect(pageB.locator("body")).not.toContainText("Tenant A");
    // API with B's real session cookie.
    const get = await pageB.request.get(`/api/v1/workspaces/${id}`);
    expect(get.status()).toBe(404);
    const patch = await pageB.request.patch(`/api/v1/workspaces/${id}`, {
      data: { version: 1, displayName: "Hijacked by B" },
      headers: { origin: "http://localhost:3100" },
    });
    expect(patch.status()).toBe(404);
    for (const sub of ["categories", "ledger-accounts", "audit-events"]) {
      expect((await pageB.request.get(`/api/v1/workspaces/${id}/${sub}`)).status()).toBe(404);
    }
  }
  // Guessed IDs are indistinguishable from foreign ones.
  const guessed = await pageB.request.get(`/api/v1/workspaces/7f1d2c3b-0000-4000-8000-000000000001`);
  expect(guessed.status()).toBe(404);
  // B's combined view and workspace list exclude A.
  const list = await (await pageB.request.get("/api/v1/workspaces")).json();
  expect(list.data.map((w: { id: string }) => w.id)).not.toContain(aPersonal);
  const combined = await (await pageB.request.get("/api/v1/combined")).json();
  expect(JSON.stringify(combined)).not.toContain(aBiz);

  // A's data was not modified.
  await page.goto(`/app/w/${aBiz}`);
  await expect(page.getByTestId("workspace-title")).toHaveText("Tenant A Holdings LLC");
  await ctxB.close();
});

test("anonymous API requests are rejected with 401", async ({ playwright }) => {
  const anon = await playwright.request.newContext({ baseURL: "http://localhost:3100" });
  for (const path of ["/api/v1/me", "/api/v1/workspaces", "/api/v1/combined", "/api/v1/workspaces/7f1d2c3b-0000-4000-8000-000000000001"]) {
    expect((await anon.get(path)).status()).toBe(401);
  }
  const res = await anon.get("/api/v1/health");
  expect(res.status()).toBe(200);
  // Security headers are present.
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(res.headers()["x-powered-by"]).toBeUndefined();
  await anon.dispose();
});

test("English sign-in screen renders left-to-right", async ({ page, context }) => {
  await context.addCookies([{ name: "tharaa_locale", value: "en", url: "http://localhost:3100" }]);
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome back");
  await page.screenshot({ path: `${SHOTS}/09-login-en-ltr-desktop.png` });
});
