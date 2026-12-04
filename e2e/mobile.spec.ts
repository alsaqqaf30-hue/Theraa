import { expect, test } from "@playwright/test";
import { SHOTS, createBusiness, newEmail, noHorizontalScroll, registerVerifiedWithPersonal } from "./helpers";

test("mobile RTL shell: bottom navigation, drawer, mode tabs, no horizontal scroll (M25-F17, M25-F18)", async ({ page }, info) => {
  const tag = info.project.name;
  await page.goto("/login");
  await noHorizontalScroll(page);
  await page.screenshot({ path: `${SHOTS}/${tag}-01-login-ar.png` });

  await page.goto("/register");
  await noHorizontalScroll(page);

  const personalId = await registerVerifiedWithPersonal(page, "نورة التجريبية", newEmail(`m-${tag}`));
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByTestId("bottom-nav")).toBeVisible();
  await expect(page.locator("[data-testid=mode-tabs]:visible")).toBeVisible();
  await noHorizontalScroll(page);
  await page.screenshot({ path: `${SHOTS}/${tag}-02-personal-overview-ar.png` });

  await page.getByTestId("open-drawer").click();
  await expect(page.getByTestId("drawer")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/${tag}-03-drawer-ar.png` });
  await page.getByTestId("drawer").getByRole("link").first().click();
  await expect(page.getByTestId("drawer")).toHaveCount(0);

  await page.goto("/app/businesses/new");
  await noHorizontalScroll(page);
  await page.screenshot({ path: `${SHOTS}/${tag}-04-business-form-ar.png` });
  await createBusiness(page, "مؤسسة الصقر التجريبية");
  await page.getByTestId("workspace-switcher").click();
  await page.screenshot({ path: `${SHOTS}/${tag}-05-switcher-ar.png` });
  await page.getByTestId("switch-personal").click();
  await expect(page).toHaveURL(new RegExp(personalId));
});

test("core forms are usable at 360px wide and by keyboard (M25-F17)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/register");
  await noHorizontalScroll(page);
  for (const id of ["#name", "#email", "#password", "#confirmPassword"]) {
    const box = await page.locator(id).boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 360).toBeTruthy();
  }
  await page.locator("#name").focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("#email")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#password")).toBeFocused();
});
