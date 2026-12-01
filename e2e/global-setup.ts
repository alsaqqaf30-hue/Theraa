import { resetTestDatabase } from "../tests/helpers/reset-test-db";
import { E2E_DATABASE_URL, E2E_OUTBOX_DIR } from "../playwright.config";

export default async function globalSetup() {
  await resetTestDatabase(E2E_DATABASE_URL, E2E_OUTBOX_DIR);
}
