import { expect, test } from "@playwright/test";
import { newEmail, noHorizontalScroll, registerVerifiedWithPersonal, SHOTS } from "./helpers";

test("mobile: add by voice/typing, preview fields and drafts fit a phone screen in RTL", async ({ page }, info) => {
  await page.addInitScript(`
    class FakeRecognition { start(){ setTimeout(()=>{ const r=Object.assign([{transcript:"امس خمسطعش درهم تاكسي"}],{isFinal:true}); this.onresult&&this.onresult({resultIndex:0,results:[r]}); },50);} stop(){ setTimeout(()=>this.onend&&this.onend(),30);} abort(){ setTimeout(()=>this.onend&&this.onend(),30);} }
    window.SpeechRecognition = FakeRecognition; window.webkitSpeechRecognition = FakeRecognition;
  `);
  const ws = await registerVerifiedWithPersonal(page, "مستخدم الجوال", newEmail("p5m"));
  await page.goto(`/app/w/${ws}/accounts`);
  await page.getByTestId("account-add").click();
  await page.getByTestId("account-name").fill("كاش");
  await page.getByTestId("account-opening").fill("500");
  await page.getByTestId("account-create").click();
  await expect(page.getByTestId("account-card")).toHaveCount(1);
  await page.goto(`/app/w/${ws}/transactions`);
  await page.getByTestId("voice-start").click();
  await page.getByTestId("voice-stop").click();
  await expect(page.getByTestId("preview-item")).toHaveCount(1);
  await expect(page.getByTestId("field-amount")).toHaveValue("15");
  await noHorizontalScroll(page);
  await page.screenshot({ path: `${SHOTS}/p5-${info.project.name}-01-voice-preview-ar.png`, fullPage: true });
  await page.getByTestId("confirm-save").click();
  await expect(page.getByTestId("draft-card")).toHaveCount(1);
  await page.getByTestId("draft-post").click();
  await expect(page.getByTestId("txn-row")).toHaveCount(1);
  await noHorizontalScroll(page);
  await page.screenshot({ path: `${SHOTS}/p5-${info.project.name}-02-posted-ar.png`, fullPage: true });
});
