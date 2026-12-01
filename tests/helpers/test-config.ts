/**
 * Integration/E2E test configuration. Uses a dedicated local database
 * (tharaa_test by default) that is DROPPED and recreated on every run.
 * Only synthetic data is ever written. Override with TEST_DATABASE_URL.
 */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://tharaa:tharaa_local_dev@localhost:5432/tharaa_test";
export const TEST_BASE_URL = "http://localhost:3100";
export const TEST_OUTBOX_DIR = ".dev-outbox-test";
// Test-only secret: not used anywhere else, never a production value.
export const TEST_AUTH_SECRET = "test-only-secret-for-local-automated-tests-0123456789";
