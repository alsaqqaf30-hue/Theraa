import Link from "next/link";
import { PasskeyManager } from "@/components/forms/PasskeyUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";

export default async function SettingsPage() {
  await requirePageSession();
  const { t } = await getI18n();
  const groups = [
    { title: t.settings.security, items: [t.settings.password, t.settings.mfa, t.settings.sessions] },
    { title: t.settings.privacy, items: [t.settings.export, t.settings.deletion, t.settings.backups] },
  ];
  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title={t.settings.title} />
      <section className="card p-5 sm:p-6" data-testid="settings-channels">
        <h2 className="mb-2 text-base font-semibold">{t.p5.reminders.title}</h2>
        <ul className="divide-y divide-border text-sm">
          <li className="py-3"><Link className="font-medium underline" href="/app/settings/whatsapp">{t.p5.whatsapp.title}</Link></li>
          <li className="py-3"><Link className="font-medium underline" href="/app/settings/reminders">{t.p5.reminders.title}</Link></li>
          <li className="py-3"><Link className="font-medium underline" href="/app/settings/support" data-testid="settings-support">{t.p5.support.title}</Link></li>
        </ul>
      </section>
      <PasskeyManager t={t.p5.passkeys} />
      {groups.map((g) => (
        <section key={g.title} className="card p-5 sm:p-6">
          <h2 className="mb-2 text-base font-semibold">{g.title}</h2>
          <ul className="divide-y divide-border text-sm">
            {g.items.map((i) => (
              <li key={i} className="flex items-center justify-between gap-3 py-3">
                <span>{i}</span>
                <span className="chip bg-accent-soft text-accent-ink">{t.common.notAvailableYet} · {t.common.checkpoint} D</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
