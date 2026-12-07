import { PrivacyPanel } from "@/components/forms/SecurityUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession, STEP_UP_SECONDS } from "@/server/auth/session";
import { BACKUP_RETENTION_DAYS, deletionStatus } from "@/server/services/account-deletion";
import { exportableWorkspaces } from "@/server/services/account-data";

/** M25-F12 export and M25-F11 deletion. Both need a sign-in from the last 15 minutes (M25-F03). */
export default async function PrivacyPage() {
  const session = await requirePageSession();
  const { t, locale } = await getI18n();
  const [workspaces, status] = await Promise.all([exportableWorkspaces(session.user.id), deletionStatus(session.user.id)]);
  // eslint-disable-next-line react-hooks/purity -- request-time check, rendered per request
  const recent = (Date.now() - session.createdAt.getTime()) / 1000 <= STEP_UP_SECONDS;
  return (
    <div className="max-w-3xl space-y-6" data-testid="privacy-page">
      <PageHeader title={t.p5.privacy.title} subtitle={t.p5.privacy.subtitle} />
      <PrivacyPanel
        t={t.p5.privacy}
        workspaces={workspaces}
        recent={recent}
        plan={status.plan}
        request={status.request}
        email={session.user.email}
        backupDays={BACKUP_RETENTION_DAYS}
        locale={locale}
      />
    </div>
  );
}
