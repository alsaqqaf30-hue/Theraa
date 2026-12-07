import { timingSafeEqual } from "node:crypto";
import { getEnv } from "@/server/env";
import { runNotifications } from "@/server/services/notifications";
import { runDueReminders } from "@/server/services/reminders";
import { purgeExpiredSms } from "@/server/services/sms";
import { runAccountDeletions } from "@/server/services/account-deletion";

/**
 * Hosted scheduler tick (Vercel Cron or any cron hitting this URL every 5–15
 * minutes) with `Authorization: Bearer <CRON_SECRET>`. Idempotent: each
 * user/slot/day runs once whatever the number of ticks.
 */
export async function GET(request: Request) {
  const secret = getEnv().CRON_SECRET;
  const given = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret ?? ""}`;
  if (!secret || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    return new Response("forbidden", { status: 403 });
  }
  const now = new Date();
  const created = await runDueReminders(now);
  const notices = await runNotifications(now);
  const smsPurged = await purgeExpiredSms(now);
  const deletions = await runAccountDeletions(now);
  return Response.json({ ran: created.length, outcomes: created.map((c) => c.outcome), notifications: notices.map((n) => `${n.kind}:${n.status}`), smsPurged, deletions: deletions.map((d) => d.outcome) }, { headers: { "cache-control": "no-store" } });
}
