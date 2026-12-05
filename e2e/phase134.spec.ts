import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { OUTBOX, SHOTS, createBusiness, newEmail, registerVerifiedWithPersonal } from "./helpers";

/**
 * Phase 1 money operations (transfer, split, edit, refund, search), Phase 3
 * commitments and Phase 4 members/approval, end to end against the
 * production build with synthetic data only.
 */

test.describe.configure({ mode: "serial" });

let page: Page;
let ws: string;

async function addAccount(p: Page, w: string, name: string, kind: string, opening: string) {
  await p.goto(`/app/w/${w}/accounts`);
  await p.getByTestId("account-add").click();
  await p.getByTestId("account-name").fill(name);
  await p.getByTestId("account-kind").selectOption(kind);
  await p.getByTestId("account-opening").fill(opening);
  await p.getByTestId("account-create").click();
  await expect(p.getByTestId("account-card").filter({ hasText: name })).toBeVisible();
}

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

const row = (p: Page, text: string) => p.getByTestId("txn-row").filter({ hasText: text });

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  page = await context.newPage();
  ws = await registerVerifiedWithPersonal(page, "مستخدم العمليات", newEmail("ops"));
  await addAccount(page, ws, "محفظة كاش", "cash_wallet", "1000");
  await addAccount(page, ws, "حساب البنك", "bank_current", "5000");
});

test("transfer between accounts keeps total cash and is not an expense", async () => {
  await page.goto(`/app/w/${ws}/transactions`);
  await page.getByTestId("transfer-open").click();
  const form = page.getByTestId("transfer-form");
  await form.getByTestId("transfer-from").selectOption({ label: "حساب البنك · AED" });
  await form.getByTestId("transfer-to").selectOption({ label: "محفظة كاش · AED" });
  await form.getByTestId("transfer-amount").fill("300");
  await page.screenshot({ path: `${SHOTS}/p1-01-transfer-form-ar.png`, fullPage: true });
  await form.getByTestId("transfer-submit").click();
  await expect(page.locator('[data-testid="txn-row"][data-kind="transfer"]')).toHaveCount(1);
  await expect(row(page, "حساب البنك → محفظة كاش")).toBeVisible();
  await page.goto(`/app/w/${ws}/accounts`);
  await expect(page.getByTestId("account-card").filter({ hasText: "محفظة كاش" }).getByTestId("account-balance")).toContainText("1,300.00");
  await expect(page.getByTestId("account-card").filter({ hasText: "حساب البنك" }).getByTestId("account-balance")).toContainText("4,700.00");
  await page.goto(`/app/w/${ws}/reports?from=2020-01-01&to=2030-12-31`);
  await expect(page.getByTestId("tile-expense")).toContainText("0.00");
});

test("split one expense 60/40 across two categories", async () => {
  await page.goto(`/app/w/${ws}/transactions`);
  await page.getByTestId("capture-text").fill("دفعت ١٠٠ درهم سوبرماركت كاش");
  await page.getByTestId("capture-preview-btn").click();
  const item = page.getByTestId("preview-item").first();
  await item.getByTestId("split-toggle").check();
  const lines = item.getByTestId("split-line");
  await expect(lines).toHaveCount(2);
  await lines.nth(0).getByTestId("split-amount").fill("60");
  await lines.nth(1).getByTestId("split-category").selectOption({ index: 3 });
  await lines.nth(1).getByTestId("split-amount").fill("40");
  await expect(item.getByTestId("split-remaining")).toContainText("0");
  await page.screenshot({ path: `${SHOTS}/p1-02-split-ar.png`, fullPage: true });
  await page.getByTestId("confirm-save").click();
  await expect(page.getByTestId("draft-card")).toHaveCount(1);
  await page.getByTestId("draft-post").click();
  await expect(page.locator('[data-testid="txn-row"][data-kind="expense"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="txn-row"][data-kind="expense"]').first()).toContainText("+");
  await page.goto(`/app/w/${ws}/reports?from=2020-01-01&to=2030-12-31`);
  await expect(page.getByTestId("tile-expense")).toContainText("100.00");
});

test("edit a posted expense, then refund part of it", async () => {
  await page.goto(`/app/w/${ws}/transactions`);
  await page.getByTestId("capture-text").fill("دفعت ٨٠ درهم مطعم كاش");
  await page.getByTestId("capture-preview-btn").click();
  await page.getByTestId("preview-item").first().getByTestId("field-description").fill("مطعم تجريبي");
  await page.getByTestId("confirm-save").click();
  await page.getByTestId("draft-post").click();
  const r = row(page, "مطعم تجريبي");
  await expect(r).toHaveCount(1);
  await r.getByTestId("txn-edit").click();
  const form = page.getByTestId("txn-edit-form");
  await expect(form.getByTestId("field-amount")).toHaveValue("80.00");
  await form.getByTestId("field-amount").fill("85");
  await form.getByTestId("edit-reason").fill("الفاتورة ٨٥");
  await page.screenshot({ path: `${SHOTS}/p1-03-edit-posted-ar.png`, fullPage: true });
  await form.getByTestId("edit-save").click();
  await expect(row(page, "مطعم تجريبي").first().getByTestId("txn-amount")).toContainText("85.00");

  await row(page, "مطعم تجريبي").first().getByTestId("txn-refund").click();
  await page.getByTestId("txn-refund-form").getByTestId("refund-amount").fill("30");
  await page.getByTestId("refund-submit").click();
  await expect(page.locator('[data-testid="txn-row"][data-kind="refund"]')).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/p1-04-refund-ar.png`, fullPage: true });
  // 100 split + 85 − 30 refund = 155
  await page.goto(`/app/w/${ws}/reports?from=2020-01-01&to=2030-12-31`);
  await expect(page.getByTestId("tile-expense")).toContainText("155.00");
});

test("search and filters narrow the list; paging links keep the filters", async () => {
  await page.goto(`/app/w/${ws}/transactions`);
  await page.getByTestId("filter-q").fill("مطعم تجريبي");
  await page.getByTestId("filter-apply").click();
  await expect(page).toHaveURL(/q=/);
  await expect(page.getByTestId("txn-row")).toHaveCount(2); // the expense and its refund
  await page.getByTestId("filter-kind").selectOption("refund");
  await page.getByTestId("filter-apply").click();
  await expect(page.getByTestId("txn-row")).toHaveCount(1);
  await page.goto(`/app/w/${ws}/transactions?minAmount=90&maxAmount=110&kind=expense`);
  await expect(page.getByTestId("txn-row")).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/p1-05-search-ar.png`, fullPage: true });
  await page.goto(`/app/w/${ws}/transactions?pageSize=2&sort=amount_desc`);
  await expect(page.getByTestId("txn-row")).toHaveCount(2);
  await page.getByTestId("page-next").click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page).toHaveURL(/sort=amount_desc/);
});

test("commitment: planned rent is not money until a payment draft is posted", async () => {
  await page.goto(`/app/w/${ws}/commitments`);
  await expect(page.getByTestId("commitments-empty")).toBeVisible();
  await page.getByTestId("commitment-name").fill("إيجار تجريبي");
  await page.getByTestId("commitment-amount").fill("4000");
  await page.getByTestId("commitment-category").selectOption({ index: 1 });
  await page.getByTestId("commitment-account").selectOption({ label: "حساب البنك · AED" });
  await page.getByTestId("commitment-save").click();
  await expect(page.getByTestId("commitment-row")).toHaveCount(1);
  const occ = page.getByTestId("occurrence-row").first();
  await expect(occ).toHaveAttribute("data-state", "planned");
  await expect(page.getByTestId("annualized")).toContainText("48,000.00");
  await page.screenshot({ path: `${SHOTS}/p3-01-commitments-ar.png`, fullPage: true });
  await occ.getByTestId("occ-prepare").click();
  await expect(page.getByTestId("occurrence-row").first()).toHaveAttribute("data-state", "drafted");
  await page.goto(`/app/w/${ws}/transactions`);
  await page.getByTestId("draft-card").filter({ hasText: "إيجار تجريبي" }).getByTestId("draft-post").click();
  await expect(row(page, "إيجار تجريبي")).toHaveCount(1);
  await page.goto(`/app/w/${ws}/commitments`);
  await expect(page.getByTestId("occurrence-row").first()).toHaveAttribute("data-state", "paid");
});

test("members: invite a staff contributor; their draft waits for approval and they see no balances or reports", async ({ browser }) => {
  const biz = await createBusiness(page, "Synthetic Roles Trading LLC");
  await addAccount(page, biz, "صندوق المصروفات", "cash_wallet", "500");
  await page.goto(`/app/w/${biz}/members`);
  const staffEmail = newEmail("staff");
  await page.getByTestId("invite-email").fill(staffEmail);
  await page.getByTestId("invite-role").selectOption("contributor");
  await page.getByTestId("invite-send").click();
  await expect(page.getByTestId("invite-created")).toBeVisible();
  await expect(page.getByTestId("invite-row")).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/p4-01-members-ar.png`, fullPage: true });

  const staffCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const staff = await staffCtx.newPage();
  await registerVerifiedWithPersonal(staff, "موظف تجريبي", staffEmail);
  await staff.goto(await inviteLink(staffEmail));
  await staff.getByTestId("invite-accept-button").click();
  await expect(staff).toHaveURL(new RegExp(`/app/w/${biz}$`));

  await staff.goto(`/app/w/${biz}/transactions`);
  await expect(staff.getByTestId("approval-hint")).toBeVisible();
  await expect(staff.getByTestId("txn-filters")).toHaveCount(0);
  await staff.getByTestId("capture-text").fill("دفعت ٧٥ درهم قرطاسية");
  await staff.getByTestId("capture-preview-btn").click();
  await staff.getByTestId("preview-item").first().getByTestId("field-category").selectOption({ index: 1 });
  await staff.getByTestId("confirm-save").click();
  await expect(staff.getByTestId("draft-awaiting")).toBeVisible();
  await expect(staff.getByTestId("draft-post")).toHaveCount(0);
  await staff.screenshot({ path: `${SHOTS}/p4-02-staff-awaiting-ar.png`, fullPage: true });
  await staff.goto(`/app/w/${biz}/accounts`);
  await expect(staff.getByTestId("account-card")).toHaveCount(1);
  await expect(staff.getByTestId("account-balance")).toHaveCount(0);
  await staff.goto(`/app/w/${biz}/reports`);
  await expect(staff.getByTestId("no-access")).toBeVisible();

  // Owner approves.
  await page.goto(`/app/w/${biz}/transactions`);
  await page.getByTestId("draft-card").filter({ hasText: "75" }).getByTestId("draft-post").click();
  await expect(page.getByTestId("txn-row")).toHaveCount(1);
  await page.goto(`/app/w/${biz}/members`);
  await expect(page.getByTestId("member-row")).toHaveCount(2);
  await expect(page.getByTestId("activity-row").filter({ hasText: "draft.posted" })).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/p4-03-activity-ar.png`, fullPage: true });

  // Revoke: the staff member's open session loses access on the next request.
  await page.getByTestId("member-row").filter({ hasText: "موظف تجريبي" }).getByTestId("member-remove").click();
  await expect(page.getByTestId("member-row")).toHaveCount(1);
  await staff.goto(`/app/w/${biz}/transactions`);
  await expect(staff.getByTestId("not-found")).toBeVisible();
  expect((await staff.request.get(`/api/v1/workspaces/${biz}/drafts`)).status()).toBe(404);
  await staffCtx.close();
});
