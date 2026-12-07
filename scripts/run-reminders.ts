/**
 * Reminder scheduler tick. Run every 5 minutes from cron, e.g.
*   every 5 minutes:  cd /path/to/tharaa && pnpm reminders:run
 * Each user/slot/day is handled at most once (unique run row), so overlapping
 * or repeated ticks never send twice. Outbound WhatsApp and calls stay
 * simulated/disabled unless explicitly enabled in the environment.
 */
import "dotenv/config";
import { closeDb } from "../src/server/db/client";
import { runNotifications } from "../src/server/services/notifications";
import { runDueReminders } from "../src/server/services/reminders";

async function tick() {
  const now = new Date();
  const runs = await runDueReminders(now);
  console.log(`reminders: ${runs.length} run(s) ${runs.map((r) => `${r.slot}=${r.outcome}${r.detail ? `(${r.detail})` : ""}`).join(" ")}`);
  const notices = await runNotifications(now);
  console.log(`notifications: ${notices.length} ${notices.map((n) => `${n.kind}=${n.status}`).join(" ")}`);
}

tick()
  .catch((err) => {
    console.error("reminders failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(closeDb);
