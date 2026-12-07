import { AlertSettings } from "@/components/capture/AlertSettings";
import { ReminderSettingsForm } from "@/components/capture/ChannelSettings";
import { PushToggle } from "@/components/capture/PushToggle";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";
import { getEnv } from "@/server/env";
import { getNotificationPrefs, recentNotifications } from "@/server/services/notifications";
import { getReminderSettings, recentRuns } from "@/server/services/reminders";
import { writableWorkspaces } from "../channel-helpers";

export default async function RemindersPage() {
  const session = await requirePageSession();
  const { t } = await getI18n();
  const p5 = t.p5;
  const labels = { personal: t.workspace.personalBadge, business: t.workspace.businessBadge, household: t.workspace.householdBadge };
  const [settings, runs, workspaces, prefs, notices, readable] = await Promise.all([
    getReminderSettings(session.user.id),
    recentRuns(session.user.id),
    writableWorkspaces(session.user.id, labels),
    getNotificationPrefs(session.user.id),
    recentNotifications(session.user.id),
    writableWorkspaces(session.user.id, labels, ["budgets:read", "reports:read"]),
  ]);
  const dubai = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai", dateStyle: "short", timeStyle: "short", hourCycle: "h23" }).format(d);
  return (
    <div className="max-w-3xl space-y-6" data-testid="reminders-page">
      <PageHeader title={p5.reminders.title} subtitle={p5.reminders.subtitle} />
      <PushToggle t={p5} />
      <ReminderSettingsForm t={p5} initial={settings} workspaces={workspaces} simulation={getEnv().APP_ENV !== "production"} />
      <AlertSettings t={p5} initial={prefs} workspaces={readable} log={notices.map((n) => ({ id: n.id, kind: n.kind, channel: n.channel, status: n.status, detail: n.detail, createdAt: n.createdAt.toISOString() }))} />
      <section className="card p-5 sm:p-6">
        <h2 className="mb-3 text-base font-semibold">{p5.reminders.history}</h2>
        {runs.length === 0 ? <p className="text-sm text-muted">{p5.reminders.none}</p> : (
          <table className="w-full text-sm" data-testid="rem-history">
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} className="border-t border-border" data-testid="rem-run-row" data-outcome={r.outcome} data-channel={r.channel}>
                  <td className="tabular py-2" dir="ltr">{dubai(r.scheduledFor)}</td>
                  <td className="py-2">{p5.reminders.channels[r.channel]}</td>
                  <td className="py-2 font-semibold">{p5.reminders.outcomes[r.outcome]}</td>
                  <td className="py-2 text-xs text-muted">{r.detail ?? ""}{r.mode === "simulation" ? ` · ${p5.simulationOnly}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
