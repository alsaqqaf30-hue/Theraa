import "server-only";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getEnv } from "../env";

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  kind: "verify-email" | "reset-password" | "workspace-invite" | "account-deletion";
  /** Action link (verification / reset). Only ever written to the local dev outbox. */
  actionUrl?: string;
}

/**
 * Email delivery boundary. THARAA has no approved email provider yet (a paid
 * service decision for the owner), so the only transport is a LOCAL TEST
 * SETUP: `dev-outbox` writes each message as JSON into DEV_OUTBOX_DIR. It is
 * rejected by env validation when APP_ENV=production. With `disabled`, no
 * message is produced and users cannot complete verification.
 */
export async function sendMail(mail: OutgoingMail): Promise<void> {
  const env = getEnv();
  if (env.MAIL_TRANSPORT === "dev-outbox") {
    const dir = path.resolve(env.DEV_OUTBOX_DIR);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, `${Date.now()}-${randomUUID()}.json`);
    await writeFile(file, JSON.stringify({ ...mail, sentAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
    return;
  }
  // Never log the action URL or token.
  console.warn(`[mail] transport disabled; "${mail.kind}" email was not sent`);
}
