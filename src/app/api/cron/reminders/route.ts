import { timingSafeEqual } from "node:crypto";
import { getEnv } from "@/server/env";
import { runDueReminders } from "@/server/services/reminders";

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
  const created = await runDueReminders(new Date());
  return Response.json({ ran: created.length, outcomes: created.map((c) => c.outcome) }, { headers: { "cache-control": "no-store" } });
}
