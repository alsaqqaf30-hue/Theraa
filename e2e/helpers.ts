import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

export const OUTBOX = ".dev-outbox-e2e";
export const PASSWORD = "Synthetic-E2E-Pass-123";
export const SHOTS = "docs/screenshots";

export const newEmail = (label: string) => `${label}-${randomUUID().slice(0, 8)}@example.test`;

export async function verificationLink(email: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const files = readdirSync(OUTBOX).sort().reverse();
    for (const f of files) {
      const m = JSON.parse(readFileSync(path.join(OUTBOX, f), "utf8"));
      if (m.to === email && m.kind === "verify-email") return m.actionUrl;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no verification mail for ${email}`);
}

export async function register(page: Page, name: string, email: string) {
  await page.goto("/register");
  await page.locator("#name").fill(name);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.locator("#confirmPassword").fill(PASSWORD);
  await page.locator("form button[type=submit]").click();
  await expect(page).toHaveURL(/\/check-email/);
}

/** Registers, verifies via the emailed link (auto sign-in), and creates the personal workspace. */
export async function registerVerifiedWithPersonal(page: Page, name: string, email: string): Promise<string> {
  await register(page, name, email);
  await page.goto(await verificationLink(email));
  await expect(page).toHaveURL(/\/app\/onboarding/);
  await page.getByTestId("onboarding-form").locator("button[type=submit]").click();
  await expect(page).toHaveURL(/\/app\/w\/[0-9a-f-]{36}$/);
  return page.url().split("/app/w/")[1];
}

export async function createBusiness(page: Page, legalName: string, tradeName?: string): Promise<string> {
  await page.goto("/app/businesses/new");
  await page.locator("#legalName").fill(legalName);
  if (tradeName) await page.locator("#tradeName").fill(tradeName);
  await page.getByTestId("business-form").locator("button[type=submit]").click();
  await expect(page).toHaveURL(/\/app\/w\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("workspace-overview")).toHaveAttribute("data-workspace-kind", "business");
  return page.url().split("/app/w/")[1];
}

export async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "page must not scroll horizontally").toBeLessThanOrEqual(0);
}
