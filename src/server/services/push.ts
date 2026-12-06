import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { sendNotification } from "web-push";
import { getDb } from "../db/client";
import { pushSubscriptions } from "../db/schema";
import { getEnv } from "../env";
import { validationFailed } from "../errors";

/**
 * Web Push (M25-F20 / reminders). Works on Android Chrome, desktop browsers and
 * iPhone (iOS 16.4+) once THARAA is added to the home screen. Keys come from
 * VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (generate with `pnpm push:keys`).
 * Notification text never contains amounts or balances; it links into the app.
 */

export function pushPublicKey(): string | null {
  const env = getEnv();
  return env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY ? env.VAPID_PUBLIC_KEY : null;
}

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export async function savePushSubscription(userId: string, sub: PushSubscriptionInput) {
  let host: string;
  try {
    const u = new URL(sub.endpoint);
    if (u.protocol !== "https:") throw new Error();
    host = u.hostname;
  } catch {
    throw validationFailed([{ path: ["endpoint"], message: "Invalid push endpoint", code: "invalid" }]);
  }
  void host;
  await getDb()
    .insert(pushSubscriptions)
    .values({ userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth, revokedAt: null } });
}

export async function removePushSubscription(userId: string, endpoint?: string) {
  await getDb()
    .update(pushSubscriptions)
    .set({ revokedAt: new Date() })
    .where(and(eq(pushSubscriptions.userId, userId), isNull(pushSubscriptions.revokedAt), ...(endpoint ? [eq(pushSubscriptions.endpoint, endpoint)] : [])));
}

export async function pushDeviceCount(userId: string) {
  const rows = await getDb().select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), isNull(pushSubscriptions.revokedAt)));
  return rows.length;
}

export interface PushMessage {
  title: string;
  body: string;
  /** App path, e.g. /app/w/<id>/capture (base path is added by the service worker). */
  url: string;
  tag?: string;
}

export type PushSender = (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string) => Promise<{ statusCode: number }>;

/** Sends to every active device of the user. Expired endpoints (404/410) are revoked. */
export async function sendPush(userId: string, msg: PushMessage, sender?: PushSender): Promise<{ status: "sent" | "failed"; detail: string | null; sent: number }> {
  const env = getEnv();
  if (!sender && !pushPublicKey()) return { status: "failed", detail: "push_not_configured", sent: 0 };
  const db = getDb();
  const subs = await db.select().from(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), isNull(pushSubscriptions.revokedAt)));
  if (subs.length === 0) return { status: "failed", detail: "no_push_device", sent: 0 };
  const send: PushSender =
    sender ??
    ((sub, payload) =>
      sendNotification(sub, payload, {
        vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY! },
        TTL: 3600,
        urgency: "normal",
        timeout: 10_000,
      }));
  let sent = 0;
  let lastError: string | null = null;
  for (const s of subs) {
    try {
      await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg));
      sent++;
      await db.update(pushSubscriptions).set({ lastSuccessAt: new Date() }).where(eq(pushSubscriptions.id, s.id));
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode;
      lastError = code ? `http_${code}` : "network";
      if (code === 404 || code === 410) await db.update(pushSubscriptions).set({ revokedAt: new Date() }).where(eq(pushSubscriptions.id, s.id));
    }
  }
  return sent > 0 ? { status: "sent", detail: null, sent } : { status: "failed", detail: lastError, sent: 0 };
}
