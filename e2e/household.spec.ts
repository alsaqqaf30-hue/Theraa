import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { newEmail, OUTBOX, registerVerifiedWithPersonal, SHOTS } from "./helpers";

/** M24-F07 / M02-F09 family space against the production build. Synthetic users only. */
async function inviteLink(email: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    for (const f of readdirSync(OUTBOX).sort().reverse()) {
      const m = JSON.parse(readFileSync(path.join(OUTBOX, f), "utf8"));
      if (m.to === email && m.kind === "workspace-invite") return m.actionUrl;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no invite for ${email}`);
}

async function addAccount(p: Page, ws: string, name: string, opening: string, visibility: "shared" | "private") {
  await p.goto(`/app/w/${ws}/accounts`);
  await p.getByTestId("account-add").click();
  await p.getByTestId("account-visibility").selectOption(visibility);
  await p.getByTestId("account-name").fill(name);
  await p.getByTestId("account-kind").selectOption("bank_current");
  await p.getByTestId("account-opening").fill(opening);
  await p.getByTestId("account-create").click();
}

test("family space: shared vs private accounts, an invited adult never sees the private one, a contribution shows in the overview", async ({ browser }) => {
  const ctxA = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const mum = await ctxA.newPage();
  await registerVerifiedWithPersonal(mum, "أم تجريبية", newEmail("hh-mum-e2e"));
  await mum.getByTestId("workspace-switcher").click();
  await mum.getByTestId("switch-add-household").click();
  await mum.getByTestId("household-name").fill("بيت العائلة");
  await mum.getByTestId("household-create").click();
  await expect(mum.getByTestId("household-page")).toBeVisible();
  const home = mum.url().split("/app/w/")[1].split("/")[0];

  await addAccount(mum, home, "حساب البيت", "1000", "shared");
  await expect(mum.getByTestId("account-card").filter({ hasText: "حساب البيت" })).toBeVisible();
  await addAccount(mum, home, "حسابي الخاص", "3000", "private");
  await expect(mum.getByTestId("account-private-added")).toBeVisible();
  await expect(mum.getByTestId("account-card").filter({ hasText: "حسابي الخاص" })).toHaveCount(0);

  await mum.goto(`/app/w/${home}/members`);
  await expect(mum.getByTestId("household-roles")).toBeVisible();
  const dadEmail = newEmail("hh-dad-e2e");
  await mum.getByTestId("invite-email").fill(dadEmail);
  await mum.getByTestId("invite-role").selectOption("admin");
  await mum.getByTestId("invite-send").click();
  await expect(mum.getByTestId("invite-created")).toBeVisible();

  const ctxB = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const dad = await ctxB.newPage();
  await registerVerifiedWithPersonal(dad, "أب تجريبي", dadEmail);
  await dad.goto(await inviteLink(dadEmail));
  await dad.getByTestId("invite-accept-button").click();
  await expect(dad).toHaveURL(new RegExp(`/app/w/${home}$`));
  await dad.goto(`/app/w/${home}/accounts`);
  await expect(dad.getByTestId("account-card").filter({ hasText: "حساب البيت" })).toBeVisible();
  await expect(dad.getByTestId("account-card").filter({ hasText: "حسابي الخاص" })).toHaveCount(0);

  await mum.goto(`/app/w/${home}/household`);
  await mum.getByTestId("hh-contrib-amount").fill("500");
  await mum.getByTestId("hh-contrib-submit").click();
  await expect(mum.getByTestId("hh-contributed")).toContainText("500.00");
  await mum.screenshot({ path: `${SHOTS}/m24-07-household-ar.png`, fullPage: true });
  await dad.goto(`/app/w/${home}/household`);
  await expect(dad.getByTestId("hh-member").filter({ hasText: "أم تجريبية" })).toContainText("500.00");
  await ctxA.close();
  await ctxB.close();
});
