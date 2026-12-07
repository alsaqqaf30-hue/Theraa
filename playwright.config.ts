import { defineConfig, devices } from "@playwright/test";
import { TEST_AUTH_SECRET } from "./tests/helpers/test-config";

/**
 * End-to-end tests run against a PRODUCTION BUILD (`pnpm build` first) served
 * on port 3100 with APP_ENV=test, a dedicated database (tharaa_test_e2e,
 * dropped and recreated per run) and the local dev mail outbox.
 */
const PORT = 3100;
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? "postgres://tharaa:tharaa_local_dev@localhost:5432/tharaa_test_e2e";
export const E2E_OUTBOX_DIR = ".dev-outbox-e2e";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 60_000,
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 860 } }, testIgnore: /mobile\.spec\.ts/ },
    {
      name: "mobile-android",
      use: { ...devices["Pixel 7"] },
      testMatch: /mobile\.spec\.ts/,
    },
    {
      name: "mobile-iphone-size",
      // iPhone 13 viewport/UA emulated in Chromium (WebKit is not installed in this environment).
      use: { ...devices["iPhone 13"], browserName: "chromium", defaultBrowserType: "chromium" },
      testMatch: /mobile\.spec\.ts/,
    },
  ],
  webServer: {
    command: `pnpm start -p ${PORT}`,
    url: `http://localhost:${PORT}/api/v1/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      APP_ENV: "test",
      DATABASE_URL: E2E_DATABASE_URL,
      BETTER_AUTH_URL: `http://localhost:${PORT}`,
      BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
      MAIL_TRANSPORT: "dev-outbox",
      DEV_OUTBOX_DIR: E2E_OUTBOX_DIR,
      NEXT_TELEMETRY_DISABLED: "1",
      // Scripted AI model for ai-e2e-*@example.test accounts only (APP_ENV=test).
      AI_FAKE_PROVIDER: "1",
    },
  },
});
