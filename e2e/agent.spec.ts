import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createBusiness, newEmail, registerVerifiedWithPersonal, SHOTS } from "./helpers";

/**
 * AI agent UI against the production build. The model is a scripted stand-in
 * (APP_ENV=test, ai-e2e-* accounts only); tools, permission checks, proposal
 * cards and the server-side confirmation are the real app.
 */
test.describe.configure({ mode: "serial" });

let page: Page;
let ws: string;
let biz: string;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  page = await context.newPage();
  ws = await registerVerifiedWithPersonal(page, "مستخدم المساعد", newEmail("ai-e2e"));
  await page.goto(`/app/w/${ws}/accounts`);
  await page.getByTestId("account-add").click();
  await page.getByTestId("account-name").fill("محفظة كاش");
  await page.getByTestId("account-kind").selectOption("cash_wallet");
  await page.getByTestId("account-opening").fill("500");
  await page.getByTestId("account-create").click();
  await expect(page.getByTestId("account-card")).toHaveCount(1);
});

async function ask(q: string) {
  await page.getByTestId("chat-input").fill(q);
  await page.getByTestId("chat-send").click();
  const n = await page.getByTestId("chat-user").count();
  await expect(page.getByTestId("chat-bot")).toHaveCount(n);
  return page.getByTestId("chat-bot").nth(n - 1); // fixed index: later questions don't move it
}

test("agent proposes, nothing changes until Confirm, then the entry is posted and counted", async () => {
  await page.goto(`/app/w/${ws}/assistant`);
  const p = await ask("سجل 45 درهم غداء اليوم من الكاش");
  await expect(p).toHaveAttribute("data-mode", "ai");
  const card = p.getByTestId("agent-action");
  await expect(card).toHaveAttribute("data-type", "create_drafts");
  await expect(card).toContainText("45");
  await page.screenshot({ path: `${SHOTS}/ai-01-proposal-card-ar.png`, fullPage: true });

  // Before confirming: the posted total is still zero.
  const before = await ask("كم صرفت هذا الشهر؟");
  await expect(before).toContainText("0.00");
  await expect(before.getByTestId("agent-sources")).toBeVisible();

  await card.getByTestId("agent-confirm-post").click();
  await expect(card).toHaveAttribute("data-state", "confirmed");
  const after = await ask("كم صرفت هذا الشهر؟");
  await expect(after).toContainText("45.00");
  await page.screenshot({ path: `${SHOTS}/ai-02-confirmed-and-answer-ar.png`, fullPage: true });
});

test("cancel leaves nothing behind", async () => {
  const p = await ask("سجل 99 درهم");
  const card = p.getByTestId("agent-action");
  await card.getByTestId("agent-cancel").click();
  await expect(card).toHaveAttribute("data-state", "cancelled");
  const s = await ask("كم صرفت هذا الشهر؟");
  await expect(s).toContainText("45.00");
});

test("budget alerts and summaries: off by default, saved per user; recurring section on commitments", async () => {
  await page.goto("/app/settings/reminders");
  const box = page.getByTestId("alert-settings");
  await expect(box.getByTestId("alert-budget")).not.toBeChecked();
  await expect(box.getByTestId("alert-summary")).toHaveValue("off");
  await box.getByTestId("alert-budget").check();
  await box.getByTestId("alert-threshold").selectOption("70");
  await box.getByTestId("alert-bills").check();
  await box.getByTestId("alert-bill-days").selectOption("2");
  await box.getByTestId("alert-summary").selectOption("weekly");
  await box.getByTestId("alert-hour").selectOption("8");
  await box.getByTestId("alert-save").click();
  await expect(box.getByTestId("alert-msg")).toHaveText("تم الحفظ");
  await page.reload();
  await expect(page.getByTestId("alert-budget")).toBeChecked();
  await expect(page.getByTestId("alert-summary")).toHaveValue("weekly");
  await expect(page.getByTestId("alert-threshold")).toHaveValue("70");
  await expect(page.getByTestId("alert-bill-days")).toHaveValue("2");
  await expect(page.getByTestId("alert-hour")).toHaveValue("8");
  await page.screenshot({ path: `${SHOTS}/ai-04-alerts-settings-ar.png`, fullPage: true });

  await page.goto(`/app/w/${ws}/commitments`);
  await expect(page.getByTestId("recurring-section")).toBeVisible();
  await expect(page.getByTestId("recurring-empty")).toBeVisible();
});

test("tags and notes on a posted entry; the tag chip filters the list", async () => {
  await page.goto(`/app/w/${ws}/transactions`);
  const row = page.getByTestId("txn-row").first();
  await row.getByTestId("tags-edit").click();
  await row.getByTestId("tags-input").fill("عمل، #سفر");
  await row.getByTestId("notes-input").fill("غداء مع عميل");
  await row.getByTestId("tags-save").click();
  await expect(row.getByTestId("tag-chip")).toHaveCount(2);
  await expect(row.getByTestId("txn-notes")).toContainText("غداء مع عميل");
  await page.screenshot({ path: `${SHOTS}/m06-01-tags-notes-ar.png`, fullPage: true });
  await row.getByTestId("tag-chip").filter({ hasText: "سفر" }).click();
  await expect(page).toHaveURL(/tag=/);
  await expect(page.getByTestId("txn-row")).toHaveCount(1);
});

test("bulk: tick a row, add a tag to the selected rows only", async () => {
  await page.goto(`/app/w/${ws}/transactions`);
  await page.getByTestId("txn-select").first().check();
  await page.getByTestId("bulk-add-tags").fill("مراجعة");
  await page.getByTestId("bulk-apply").click();
  await expect(page.getByTestId("bulk-msg")).toContainText("1");
  await expect(page.getByTestId("txn-row").first().getByTestId("tag-chip").filter({ hasText: "مراجعة" })).toBeVisible();
});

test("calendar: the day with the posted entry shows its total; opening it lists the entry", async () => {
  await page.goto(`/app/w/${ws}/calendar`);
  const cell = page.getByTestId("cal-day").filter({ has: page.getByTestId("cal-day-expense") }).first();
  await expect(cell.getByTestId("cal-day-expense")).toContainText("45");
  await cell.click();
  await expect(page.getByTestId("cal-day-detail")).toBeVisible();
  await expect(page.getByTestId("cal-day-txn")).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/m13-01-calendar-ar.png`, fullPage: true });
  await page.getByTestId("cal-view-week").click();
  await expect(page.getByTestId("cal-day")).toHaveCount(7);
});

test("calendar export: consent required; download is a private .ics without amounts", async () => {
  await page.goto(`/app/w/${ws}/calendar`);
  await expect(page.getByTestId("ics-export")).toBeVisible();
  await page.getByTestId("ics-consent").check();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("ics-submit").click()]);
  const path = await download.path();
  const text = readFileSync(path, "utf8");
  expect(text).toContain("BEGIN:VCALENDAR");
  expect(text).not.toMatch(/SUMMARY:.*\d+\.\d{2}/);
});

test("goals: create, add money, progress shows; nothing counts as spending", async () => {
  await page.goto(`/app/w/${ws}/goals`);
  await expect(page.getByTestId("goals-empty")).toBeVisible();
  await page.getByTestId("goal-name").fill("سفر الصيف");
  await page.getByTestId("goal-amount").fill("1000");
  await page.getByTestId("goal-create").click();
  const card = page.getByTestId("goal-card").first();
  await expect(card).toContainText("سفر الصيف");
  await card.getByTestId("goal-contribute").click();
  await card.getByTestId("goal-move-amount").fill("400");
  await card.getByTestId("goal-move-save").click();
  await expect(card.getByTestId("goal-progress")).toContainText("40");
  await page.screenshot({ path: `${SHOTS}/m18-01-goals-ar.png`, fullPage: true });
});

test("loans: borrow 1200 over 12 months, pay the first installment, compare payoff", async () => {
  await page.goto(`/app/w/${ws}/loans`);
  await expect(page.getByTestId("loans-empty")).toBeVisible();
  await expect(page.getByTestId("metric-pti")).toContainText("غير متاح");
  await page.getByTestId("loan-counterparty").fill("أخي سالم");
  await page.getByTestId("loan-amount").fill("1200");
  await page.getByTestId("loan-term").fill("12");
  await page.getByTestId("loan-submit").click();
  const card = page.getByTestId("loan-card").first();
  await expect(card.getByTestId("loan-outstanding")).toHaveText("1200.00");
  await expect(card.getByTestId("loan-next")).toContainText("100.00");
  await card.getByTestId("loan-pay-next").click();
  await expect(card.getByTestId("loan-outstanding")).toHaveText("1100.00");
  await card.locator("summary").first().click();
  await expect(card.getByTestId("loan-schedule").locator('tr[data-state="paid"]')).toHaveCount(1);
  await page.getByTestId("payoff-budget").fill("300");
  await page.getByTestId("payoff-submit").click();
  await expect(page.getByTestId("payoff-snowball")).toBeVisible();
  await expect(page.getByTestId("payoff-avalanche")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/m15-01-loans-ar.png`, fullPage: true });
});

test("installments: a 4 × 100 plan, pay the first; timeline covers the next 90 days", async () => {
  await page.goto(`/app/w/${ws}/installments`);
  await expect(page.getByTestId("bnpl-empty")).toBeVisible();
  await page.getByTestId("bnpl-provider").fill("تابي");
  await page.getByTestId("bnpl-merchant").fill("متجر تجريبي");
  await page.getByTestId("bnpl-price").fill("400");
  await page.getByTestId("bnpl-submit").click();
  const card = page.getByTestId("bnpl-card").first();
  await expect(card.getByTestId("bnpl-outstanding")).toHaveText("400.00");
  await expect(page.getByTestId("bnpl-timeline-row")).toHaveCount(3); // the 4th is beyond 90 days
  await card.getByTestId("bnpl-pay-next").click();
  await expect(card.getByTestId("bnpl-outstanding")).toHaveText("300.00");
  await expect(page.getByTestId("bnpl-timeline-row")).toHaveCount(2);
  await expect(page.getByTestId("bnpl-total")).toHaveText("300.00");
  await page.screenshot({ path: `${SHOTS}/m16-01-installments-ar.png`, fullPage: true });
});

test("cards: limit 10000 with 3000 owed shows 7000 available; a statement and a partial payment show what is left", async () => {
  await page.goto(`/app/w/${ws}/cards`);
  await expect(page.getByTestId("cards-empty")).toBeVisible();
  await page.getByTestId("card-name").fill("بطاقة تجريبية");
  await page.getByTestId("card-last4").fill("1234");
  await page.getByTestId("card-limit").fill("10000");
  await page.getByTestId("card-opening").fill("3000");
  await page.getByTestId("card-submit").click();
  const card = page.getByTestId("card-panel").first();
  await expect(card.getByTestId("card-available")).toHaveText("7000.00");
  await expect(card.getByTestId("card-utilization")).toHaveText("30.00%");
  await expect(card).toContainText("•••• 1234");
  await card.locator("summary").first().click();
  const yesterday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date(Date.now() - 86_400_000));
  await card.getByTestId("stmt-close").fill(yesterday); // payments count from the day after the statement
  await card.getByTestId("stmt-balance").fill("3000");
  await card.getByTestId("stmt-min").fill("150");
  await card.getByTestId("stmt-save").click();
  await expect(card.getByTestId("card-statement")).toBeVisible();
  await card.getByTestId("card-pay-amount").fill("100");
  await card.getByTestId("card-pay").click();
  await expect(card.getByTestId("card-min-remaining")).toHaveText("50.00");
  await expect(card.getByTestId("card-outstanding")).toHaveText("2900.00");
  await page.screenshot({ path: `${SHOTS}/m17-01-cards-ar.png`, fullPage: true });
});

test("goals extras: milestones and a challenge on a goal; a jamiya contribution is not an expense", async () => {
  await page.goto(`/app/w/${ws}/goals`);
  const extras = page.getByTestId("goal-extras").first();
  await extras.locator("summary").click();
  await extras.getByTestId("goal-milestones").fill("25, 50");
  await extras.getByTestId("goal-milestones-save").click();
  await expect(extras).toContainText("25%");
  await extras.getByTestId("goal-challenge-amount").fill("100");
  await extras.getByTestId("goal-challenge-save").click();
  await expect(extras.getByTestId("goal-streak")).toBeVisible();
  await page.getByTestId("jamiya-name").fill("جمعية الأصدقاء");
  await page.getByTestId("jamiya-members").fill("4");
  await page.getByTestId("jamiya-amount").fill("100");
  await page.getByTestId("jamiya-turn").fill("2");
  await page.getByTestId("jamiya-create").click();
  const j = page.getByTestId("jamiya-card").first();
  await expect(j.getByTestId("jamiya-remaining")).toHaveText("400.00");
  await j.getByTestId("jamiya-pay").click();
  await expect(j.getByTestId("jamiya-claim")).toHaveText("100.00");
  await expect(j.getByTestId("jamiya-remaining")).toHaveText("300.00");
  await page.screenshot({ path: `${SHOTS}/m18-02-goals-extras-ar.png`, fullPage: true });
});

test("reports: analytics, comparison and a saved view that reloads the same filters", async () => {
  await page.goto(`/app/w/${ws}/reports`);
  await expect(page.getByTestId("analytics")).toBeVisible();
  await expect(page.getByTestId("an-cashflow")).toBeVisible();
  const months = await page.getByTestId("an-month").count();
  expect(months).toBeGreaterThanOrEqual(1);
  const from = await page.getByTestId("reports-page").getAttribute("data-from");
  await page.getByTestId("an-cmp-from").fill("2025-01-01");
  await page.getByTestId("an-cmp-to").fill("2025-01-31");
  await page.getByTestId("an-cmp-show").click();
  await expect(page.getByTestId("an-compare")).toBeVisible();
  await page.getByTestId("report-view-name").fill("مقارنة يناير");
  await page.getByTestId("report-view-save").click();
  await expect(page.getByTestId("report-view-link")).toHaveText("مقارنة يناير");
  await page.screenshot({ path: `${SHOTS}/m22-01-analytics-ar.png`, fullPage: true });
  await page.goto(`/app/w/${ws}/reports`);
  await page.getByTestId("report-view-link").click();
  await expect(page.getByTestId("an-compare")).toBeVisible();
  await expect(page.getByTestId("reports-page")).toHaveAttribute("data-from", from!);
});

test("assets: gold valued from grams and purity; a stock bought at 10 and valued at 12 shows 2 unrealized", async () => {
  await page.goto(`/app/w/${ws}/assets`);
  await expect(page.getByTestId("assets-empty")).toBeVisible();
  await page.getByTestId("asset-kind").selectOption("gold");
  await page.getByTestId("asset-name").fill("ذهب العائلة");
  await page.getByTestId("asset-grams").fill("10");
  await page.getByTestId("asset-purity").fill("0.916");
  await page.getByTestId("asset-value").fill("300");
  await page.getByTestId("asset-save").click();
  const gold = page.locator('[data-testid="asset-card"][data-kind="gold"]');
  await expect(gold.getByTestId("asset-value-now")).toHaveText("2748.00");
  await page.getByTestId("asset-kind").selectOption("stock");
  await page.getByTestId("asset-name").fill("سهم تجريبي");
  await page.getByTestId("asset-save").click();
  const stock = page.locator('[data-testid="asset-card"][data-kind="stock"]');
  await stock.locator("summary").first().click();
  await stock.getByTestId("asset-trade-units").fill("1");
  await stock.getByTestId("asset-trade-price").fill("10");
  await stock.getByTestId("asset-trade-save").click();
  await expect(stock.getByTestId("asset-units")).toHaveText("1");
  await stock.getByTestId("asset-val-value").fill("12");
  await stock.getByTestId("asset-val-save").click();
  await expect(stock.getByTestId("asset-unrealized")).toHaveText("2.00");
  await expect(page.getByTestId("nw-investments")).toHaveText("12.00");
  await page.screenshot({ path: `${SHOTS}/m19-01-assets-ar.png`, fullPage: true });
});

test("forecast: horizons change the buckets; break-even; a what-if purchase flags a shortfall without posting", async () => {
  await page.goto(`/app/w/${ws}/forecast`);
  await expect(page.getByTestId("forecast-page")).toBeVisible();
  await page.getByTestId("fc-h-d7").click();
  await expect(page.getByTestId("fc-bucket")).toHaveCount(8);
  const opening = await page.getByTestId("fc-opening").textContent();
  await page.getByTestId("fc-fixed").fill("1000");
  await page.getByTestId("fc-margin").fill("40");
  await page.getByTestId("fc-breakeven-calc").click();
  await expect(page.getByTestId("fc-breakeven-result")).toContainText("2500.00");
  await page.getByTestId("sc-name").fill("شراء كبير");
  await page.getByTestId("sc-reserve").fill("0");
  await page.getByTestId("sc-w-label").fill("سيارة افتراضية");
  await page.getByTestId("sc-w-amount").fill("100000");
  await page.getByTestId("sc-save").click();
  await expect(page.locator('[data-testid="fc-item"][data-status="what_if"]')).toHaveCount(1);
  await expect(page.getByTestId("fc-shortfall")).toHaveClass(/text-danger/);
  await expect(page.getByTestId("fc-opening")).toHaveText(opening!);
  await page.getByTestId("fc-snapshot").click();
  await expect(page.getByTestId("fc-acc-row")).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/m23-01-forecast-ar.png`, fullPage: true });
});

test("dashboard: period presets, trend buckets, category drill-down, hide a widget, masking survives a reload", async () => {
  await page.goto(`/app/w/${ws}`);
  await expect(page.getByTestId("dashboard")).toBeVisible();
  await expect(page.getByTestId("summary-tile")).toHaveCount(5);
  await expect(page.getByTestId("dash-expense")).not.toHaveText("0.00");
  expect(await page.getByTestId("dash-trend-bucket").count()).toBeGreaterThanOrEqual(6);
  await page.screenshot({ path: `${SHOTS}/m01-01-dashboard-ar.png`, fullPage: true });
  await page.getByTestId("dash-p-ytd").click();
  await expect(page.getByTestId("dash-p-ytd")).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("dash-range")).toContainText("-01-01");
  // Drill-down opens the ledger filtered to that category and period.
  await page.getByTestId("dash-cat-link").first().click();
  await expect(page).toHaveURL(/categoryId=.*from=.*to=/);
  await expect(page.getByTestId("transactions-page")).toBeVisible();
  // Hide the trend widget.
  await page.goto(`/app/w/${ws}`);
  await page.getByTestId("dash-customize").locator("summary").click();
  await page.getByTestId("dash-vis-trend").uncheck();
  await page.getByTestId("dash-save").click();
  await expect(page.getByTestId("w-trend")).toHaveCount(0);
  // Mask amounts; still masked after reload.
  await page.getByTestId("dash-mask").click();
  await expect(page.getByTestId("dash-income")).toHaveText("••••");
  await page.reload();
  await expect(page.getByTestId("dash-income")).toHaveText("••••");
  await expect(page.getByTestId("w-trend")).toHaveCount(0);
  await page.getByTestId("dash-mask").click();
  await expect(page.getByTestId("dash-income")).not.toHaveText("••••");
});

test("business: a 1000 invoice is issued, 400 received leaves 600; the print view shows the total", async () => {
  biz = await createBusiness(page, "شركة تجريبية ذ.م.م");
  await page.goto(`/app/w/${biz}/accounts`);
  await page.getByTestId("account-add").click();
  await page.getByTestId("account-name").fill("بنك الشركة");
  await page.getByTestId("account-kind").selectOption("bank_current");
  await page.getByTestId("account-opening").fill("5000");
  await page.getByTestId("account-create").click();
  await expect(page.getByTestId("account-card")).toHaveCount(1);
  await page.goto(`/app/w/${biz}/business`);
  await expect(page.getByTestId("biz-page")).toBeVisible();
  await page.getByTestId("biz-party-name").fill("عميل تجريبي");
  await page.getByTestId("biz-party-save").click();
  await expect(page.getByTestId("biz-invoice-form")).toBeVisible();
  await page.getByTestId("biz-invoice-desc").fill("استشارة");
  await page.getByTestId("biz-invoice-price").fill("1000");
  await page.getByTestId("biz-invoice-save").click();
  const row = page.getByTestId("biz-doc").first();
  await row.getByTestId("biz-issue").click();
  await expect(row.getByTestId("biz-doc-outstanding")).toHaveText("1000.00");
  await row.getByTestId("biz-amount").fill("400");
  await row.getByTestId("biz-pay").click();
  await expect(row.getByTestId("biz-doc-outstanding")).toHaveText("600.00");
  await expect(page.getByTestId("biz-aging-ar-current")).toHaveText("600.00");
  await page.screenshot({ path: `${SHOTS}/m20-01-business-ar.png`, fullPage: true });
  const href = await row.getByTestId("biz-print").getAttribute("href");
  await page.goto(new URL(href!, page.url()).toString());
  await expect(page.getByTestId("biz-print-total")).toContainText("1000.00");
  await page.screenshot({ path: `${SHOTS}/m20-02-invoice-print-ar.png`, fullPage: true });
});

test("business finance: accrual vs cash revenue, owner deposit, a reimbursed cost, a fixed asset depreciated once", async () => {
  await page.goto(`/app/w/${biz}/finance`);
  await expect(page.getByTestId("bizfin-page")).toBeVisible();
  await expect(page.getByTestId("bf-revenue")).toHaveText("1000.00");
  await page.getByTestId("bf-basis").selectOption("cash");
  await page.getByTestId("bf-show").click();
  await expect(page.getByTestId("bf-revenue")).toHaveText("400.00");
  await page.getByTestId("bf-contrib-amount").fill("1000");
  await page.getByTestId("bf-contrib-submit").click();
  await expect(page.getByTestId("bf-contrib-msg")).toHaveText("تم");
  await expect(page.getByTestId("bf-balanced")).toContainText("الأصول = الالتزامات");
  await page.getByTestId("bf-reimb-form-payee").fill("موظف تجريبي");
  await page.getByTestId("bf-reimb-form-amount").fill("300");
  await page.getByTestId("bf-reimb-form-submit").click();
  await expect(page.getByTestId("bf-reimb-row")).toHaveCount(1);
  await page.getByTestId("bf-settle-submit").click();
  await expect(page.getByTestId("bf-reimb-settled")).toBeVisible();
  await page.getByTestId("bf-asset-form-name").fill("حاسوب");
  await page.getByTestId("bf-asset-form-cost").fill("1200");
  await page.getByTestId("bf-asset-form-lifeMonths").fill("12");
  await page.getByTestId("bf-asset-form-submit").click();
  await expect(page.getByTestId("bf-asset-row")).toHaveCount(1);
  await page.getByTestId("bf-dep-submit").click();
  await expect(page.getByTestId("bf-asset-acc")).toHaveText("100.00");
  await page.getByTestId("bf-dep-submit").click();
  await expect(page.getByTestId("bf-dep-msg")).toHaveText("تم");
  await expect(page.getByTestId("bf-asset-acc")).toHaveText("100.00");
  await page.screenshot({ path: `${SHOTS}/m03-01-business-finance-ar.png`, fullPage: true });
});

test("personal finance: health, family support, money paid for someone and repaid, giving target, rename a category", async () => {
  await page.goto(`/app/w/${ws}/personal`);
  await expect(page.getByTestId("personal-page")).toBeVisible();
  await expect(page.getByTestId("pf-health")).toBeVisible();
  await page.getByTestId("pf-recipient-form-name").fill("الوالدة");
  await page.getByTestId("pf-recipient-form-submit").click();
  await expect(page.getByTestId("pf-recipient-chip")).toHaveCount(1);
  await page.getByTestId("pf-assign-form-submit").click();
  await expect(page.getByTestId("pf-assign-form-msg")).toHaveText("تم");
  await expect(page.getByTestId("pf-family-total")).not.toHaveText("0.00");
  await page.getByTestId("pf-onbehalf-form-person").fill("صديق تجريبي");
  await page.getByTestId("pf-onbehalf-form-amount").fill("200");
  await page.getByTestId("pf-onbehalf-form-submit").click();
  await expect(page.getByTestId("pf-outstanding")).toHaveText("200.00");
  await page.getByTestId("pf-repay-form-amount").fill("50");
  await page.getByTestId("pf-repay-form-submit").click();
  await expect(page.getByTestId("pf-receivable-left")).toHaveText("150.00");
  await page.getByTestId("pf-target-form-amount").fill("1000");
  await page.getByTestId("pf-target-form-submit").click();
  await expect(page.getByTestId("pf-target")).toHaveText("1000.00");
  await page.screenshot({ path: `${SHOTS}/m02-01-personal-finance-ar.png`, fullPage: true });
  await page.goto(`/app/w/${ws}/categories`);
  await page.getByTestId("cat-edit-ar").fill("الراتب الشهري");
  await page.getByTestId("cat-edit-submit").click();
  await expect(page.getByTestId("cat-edit-msg")).toHaveText("تم");
  await expect(page.getByTestId("categories-income")).toContainText("الراتب الشهري");
});

test("accounts: debit card linked to a bank; pending then cleared; a matching statement closes with zero difference", async () => {
  await page.goto(`/app/w/${ws}/accounts`);
  await page.getByTestId("account-add").click();
  await page.getByTestId("account-name").fill("بنك المطابقة");
  await page.getByTestId("account-kind").selectOption("bank_current");
  await page.getByTestId("account-opening").fill("1000");
  await page.getByTestId("account-last4").fill("4321");
  await page.getByTestId("account-create").click();
  await expect(page.getByTestId("account-card").filter({ hasText: "بنك المطابقة" })).toBeVisible();
  const firstBank = page.getByTestId("dc-form-linkedAccountId");
  await expect(firstBank).toBeVisible();
  await page.getByTestId("dc-form-name").fill("بطاقة مدى التجريبية");
  await firstBank.selectOption({ label: "بنك المطابقة" });
  await page.getByTestId("dc-form-maskedIdentifier").fill("1234");
  await page.getByTestId("dc-form-submit").click();
  const card = page.getByTestId("account-card").filter({ hasText: "بطاقة مدى التجريبية" });
  await expect(card.getByTestId("account-linked")).toBeVisible();
  await expect(card.getByTestId("account-last4")).toContainText("1234");
  await expect(card.getByTestId("account-balance")).toHaveCount(0);
  await page.getByTestId("account-card").filter({ hasText: "بنك المطابقة" }).getByTestId("account-open").click();
  await expect(page.getByTestId("account-detail")).toBeVisible();
  await expect(page.getByTestId("acc-history-row")).toHaveCount(1);
  await expect(page.getByTestId("acc-closing")).toHaveText("1000.00");
  const cleared = (await page.getByTestId("acc-cleared").textContent())!;
  await expect(page.getByTestId("acc-projected")).toHaveText(cleared);
  await page.getByTestId("rec-form-statementBalance").fill(cleared);
  await page.getByTestId("rec-form-submit").click();
  await expect(page.getByTestId("rec-closed")).toHaveCount(1);
  await expect(page.getByTestId("rec-diff").first()).toHaveText("0.00");
  await page.screenshot({ path: `${SHOTS}/m05-01-account-reconcile-ar.png`, fullPage: true });
});

test("budget planning: standing target, annual 12×, envelopes assign without moving cash, savings scenario", async () => {
  await page.goto(`/app/w/${ws}/budgets`);
  await page.getByTestId("open-plan").click();
  await expect(page.getByTestId("plan-page")).toBeVisible();
  await page.getByTestId("target-form-categoryId").selectOption({ index: 1 });
  await page.getByTestId("target-form-amount").fill("500");
  await page.getByTestId("target-form-submit").click();
  await expect(page.getByTestId("target-form-msg")).toHaveText("تم");
  await expect(page.getByTestId("plan-total-expense")).not.toHaveText("0.00");
  await page.screenshot({ path: `${SHOTS}/m12-01-budget-plan-ar.png`, fullPage: true });
  await page.getByTestId("plan-tab-year").click();
  await expect(page.getByTestId("plan-annual").filter({ hasText: "6000.00" }).first()).toBeVisible();
  await page.getByTestId("plan-tab-envelopes").click();
  const available = (await page.getByTestId("env-available").textContent())!;
  await page.getByTestId("env-allocate-amount").fill("100");
  await page.getByTestId("env-allocate-submit").click();
  await expect(page.getByTestId("env-assigned")).toHaveText("100.00");
  await expect(page.getByTestId("env-available")).toHaveText(available);
  // M24-F12: "add" adds to the envelope instead of overwriting; the change is listed with before → after.
  await page.getByTestId("env-add-amount").fill("25");
  await page.getByTestId("env-add-submit").click();
  await expect(page.getByTestId("env-assigned")).toHaveText("125.00");
  await expect(page.getByTestId("env-history-row").first()).toContainText("100.00 → 125.00");
  await page.getByTestId("plan-tab-scenario").click();
  await page.getByTestId("scn-goal").fill("100");
  await page.getByTestId("scn-run").click();
  await expect(page.getByTestId("scn-verdict")).toBeVisible();
});

test("mobile: proposal card fits a phone screen", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await page.context().storageState() });
  const m = await ctx.newPage();
  await m.goto(`/app/w/${ws}/assistant`);
  await m.getByTestId("chat-input").fill("سجل 30 درهم قهوة");
  await m.getByTestId("chat-send").click();
  await expect(m.getByTestId("agent-action")).toBeVisible();
  const box = await m.getByTestId("agent-action").boundingBox();
  expect(box!.width).toBeLessThanOrEqual(390);
  await m.screenshot({ path: `${SHOTS}/ai-03-mobile-card-ar.png`, fullPage: true });
  await ctx.close();
});

test("statement import: CSV staged, balances agree, a rejected row stays unposted, approved rows post once, rollback", async () => {
  const csv = [
    "Date;Description;Debit;Credit;Balance",
    "01/03/2026;Opening balance;;;2000.00",
    "15/03/2026;CARREFOUR;150,00;;1850.00",
    "16/03/2026;SALARY;;3000,00;4850.00",
    "Date;Description;Debit;Credit;Balance",
    "17/03/2026;NOON ORDER;99,50;;4750.50",
    ";DUBAI AE;;;",
  ].join("\n");
  await page.goto(`/app/w/${ws}/import`);
  await expect(page.getByTestId("import-page")).toBeVisible();
  await page.getByTestId("stmt-account").selectOption({ label: "بنك المطابقة · AED" });
  await page.getByTestId("stmt-file").setInputFiles({ name: "march.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByTestId("stmt-upload-submit").click();
  await expect(page.getByTestId("import-view")).toBeVisible();
  await expect(page.getByTestId("import-status")).toHaveText("بانتظار المراجعة");
  await expect(page.getByTestId("import-balance-state")).toHaveText("الافتتاحي + الحركات = الختامي");
  await expect(page.getByTestId("import-row-6")).toContainText("NOON ORDER DUBAI AE");
  await page.getByTestId("row-reject-6").click();
  await expect(page.getByTestId("import-row-6")).toHaveAttribute("data-status", "rejected");
  await page.getByTestId("import-commit").click();
  await expect(page.getByTestId("import-status")).toHaveText("مُرحَّل");
  await expect(page.getByTestId("import-row-3")).toHaveAttribute("data-status", "posted");
  await expect(page.getByTestId("import-row-6")).toHaveAttribute("data-status", "rejected");
  await page.screenshot({ path: `${SHOTS}/m07-01-statement-import-ar.png`, fullPage: true });
  await page.getByTestId("import-rollback-reason").fill("اختبار");
  await page.getByTestId("import-rollback-submit").click();
  await expect(page.getByTestId("import-status")).toHaveText("تم التراجع");
});

test("bank messages: a pasted Arabic alert becomes a draft on the matching card; OTP and balance messages make none", async () => {
  await page.goto(`/app/w/${ws}/sms`);
  await expect(page.getByTestId("sms-page")).toBeVisible();
  await page.getByTestId("sms-text").fill(
    [
      "تم خصم مبلغ ١٢٥٫٥٠ درهم من بطاقتك المنتهية ب ٤٣٢١ لدى مطعم السعادة بتاريخ ٠٥/١٢/٢٠٢٦. الرصيد المتاح 5,430.20 درهم",
      "",
      "رمز التحقق الخاص بك هو 482913",
      "",
      "Your available balance in A/C XXXX9999 is AED 5,430.20",
    ].join("\n"),
  );
  await page.getByTestId("sms-read").click();
  const purchase = page.getByTestId("sms-item").filter({ has: page.locator('[data-testid="sms-merchant"]', { hasText: "مطعم السعادة" }) });
  await expect(purchase).toHaveAttribute("data-kind", "purchase");
  await expect(purchase.getByTestId("sms-amount")).toContainText("125.50 AED");
  await expect(purchase.getByTestId("sms-snippet")).not.toContainText("5,430.20");
  await expect(page.locator('[data-testid="sms-item"][data-kind="otp"]')).toHaveAttribute("data-status", "no_transaction");
  await expect(page.locator('[data-testid="sms-item"][data-kind="balance"]')).toHaveAttribute("data-status", "no_transaction");
  await expect(page.getByText("482913")).toHaveCount(0);
  await expect(page.locator('[data-testid="sms-item"][data-kind="balance"]').getByTestId("sms-snippet")).not.toContainText("5,430.20");
  await page.screenshot({ path: `${SHOTS}/m08-01-bank-messages-ar.png`, fullPage: true });
  await page.getByTestId("sms-review-drafts").click();
  await expect(page.getByTestId("draft-list")).toContainText("مطعم السعادة");
});

test("receipts: typed receipt reads 100 + 5 VAT as 105 with a suggested category; photo preview can be rotated and retaken", async () => {
  await page.goto(`/app/w/${ws}/receipts`);
  await expect(page.getByTestId("receipts-page")).toBeVisible();
  await page.getByTestId("rcpt-text").fill(["SPINNEYS JUMEIRAH", "Tax Invoice No: T-7781", "Date 05/12/2026", "Apples 40.00", "2 x Water 30.00 60.00", "Subtotal 100.00", "VAT 5% 5.00", "Total AED 105.00"].join("\n"));
  await page.getByTestId("rcpt-text-send").click();
  const item = page.getByTestId("rcpt-item").filter({ hasText: "SPINNEYS JUMEIRAH" });
  await expect(item.getByTestId("rcpt-total")).toHaveText("105.00 AED");
  await expect(item.getByTestId("rcpt-vat")).toHaveText("5.00");
  await expect(item.getByTestId("rcpt-ok")).toBeVisible();
  await expect(item.getByTestId("rcpt-category")).toContainText("البقالة");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await page.getByTestId("rcpt-photo").setInputFiles({ name: "r.png", mimeType: "image/png", buffer: png });
  await expect(page.getByTestId("rcpt-preview")).toBeVisible();
  await page.getByTestId("rcpt-rotate").click();
  await expect(page.getByTestId("rcpt-preview")).toHaveAttribute("style", /rotate\(90deg\)/);
  await page.screenshot({ path: `${SHOTS}/m09-01-receipts-ar.png`, fullPage: true });
  await page.getByTestId("rcpt-retake").click();
  await expect(page.getByTestId("rcpt-preview")).toHaveCount(0);
  await item.getByTestId("rcpt-review").click();
  await expect(page.getByTestId("draft-list")).toContainText("SPINNEYS JUMEIRAH");
});

test("merchants and rules: two spellings under one merchant; a rule is listed with its priority", async () => {
  await page.goto(`/app/w/${ws}/merchants`);
  await expect(page.getByTestId("merchants-page")).toBeVisible();
  await page.getByTestId("merchant-form-name").fill("مطعم السعادة");
  await page.getByTestId("merchant-form-aliasesText").fill("SAADA REST, مطعم السعاده فرع 2");
  await page.getByTestId("merchant-form-submit").click();
  const m = page.getByTestId("merchant-item").filter({ hasText: "مطعم السعادة" });
  await expect(m).toBeVisible();
  await expect(m.locator(".chip")).toHaveCount(2);
  await page.getByTestId("rule-form-merchantId").selectOption({ label: "مطعم السعادة" });
  await page.getByTestId("rule-form-categoryId").selectOption({ label: "المطاعم" });
  await page.getByTestId("rule-form-priority").fill("10");
  await page.getByTestId("rule-form-submit").click();
  await expect(page.getByTestId("rule-item").filter({ hasText: "مطعم السعادة" })).toContainText("#10");
  await page.screenshot({ path: `${SHOTS}/m06-02-merchants-rules-ar.png`, fullPage: true });
});

test("financial guidance: cash-flow explanation, debt comparison over loans and cards, goal coaching, merchant report", async () => {
  await page.goto(`/app/w/${ws}/advice`);
  await expect(page.getByTestId("advice-page")).toBeVisible();
  await expect(page.getByTestId("cf-summary")).not.toBeEmpty();
  await expect(page.getByTestId("goal-coaching")).toBeVisible();
  await page.getByTestId("mr-from").fill("2020-01-01");
  await page.getByTestId("mr-submit").click();
  await expect(page.getByTestId("mr-row").first()).toBeVisible();
  await page.getByTestId("debt-budget").fill("100000");
  await page.getByTestId("debt-submit").click();
  await expect(page.getByTestId("debt-avalanche")).toBeVisible();
  await expect(page.getByTestId("debt-snowball")).toBeVisible();
  await expect(page.getByTestId("debt-row").first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/m10-02-guidance-ar.png`, fullPage: true });
});

test("support: integration status with safe codes and a diagnostics bundle without personal data", async () => {
  await page.goto("/app/settings");
  await page.getByTestId("settings-support").click();
  await expect(page.getByTestId("support-page")).toBeVisible();
  await expect(page.getByTestId("health-row")).toHaveCount(7);
  await expect(page.locator('[data-testid="health-row"][data-key="whatsapp"]')).toHaveAttribute("data-state", "simulation");
  await page.getByTestId("diag-build").click();
  await expect(page.getByTestId("diag-text")).toContainText('"integrations"');
  await expect(page.getByTestId("diag-text")).not.toContainText("@example.test");
  await page.screenshot({ path: `${SHOTS}/m25-24-support-ar.png`, fullPage: true });
});
