import { resetTestDatabase } from "./reset-test-db";
import { TEST_DATABASE_URL, TEST_OUTBOX_DIR } from "./test-config";

export default async function setup() {
  await resetTestDatabase(TEST_DATABASE_URL, TEST_OUTBOX_DIR);
}
