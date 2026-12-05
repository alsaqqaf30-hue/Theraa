/**
 * Reminder scheduler tick. Run every 5 minutes from cron, e.g.
*   every 5 minutes:  cd /path/to/tharaa && pnpm reminders:run
 * Each user/slot/day is handled at most once (unique run row), so overlapping
 * or repeated ticks never send twice. Outbound WhatsApp and calls stay
 * simulated/disabled unless explicitly enabled in the environment.
 */
import "dotenv/config";
import { closeDb } from "../src/server/db/client";
import { runDueReminders } from "../src/server/services/reminders";

runDueReminders(new Date())
  .then((runs) => console.log(`reminders: ${runs.length} run(s) ${runs.map((r) => `${r.slot}=${r.outcome}${r.detail ? `(${r.detail})` : ""}`).join(" ")}`))
  .catch((err) => {
    console.error("reminders failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(closeDb);
