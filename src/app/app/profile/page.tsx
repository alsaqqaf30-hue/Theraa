import { BadgeCheck } from "lucide-react";
import { savePreferencesAction } from "@/app/actions";
import { PreferencesForm } from "@/components/forms/WorkspaceForms";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";
import { getProfile } from "@/server/services/profile";

export default async function ProfilePage() {
  const session = await requirePageSession();
  const [{ locale, t }, profile] = await Promise.all([getI18n(), getProfile(session.user.id)]);
  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title={t.profile.title} />
      <section className="card p-5 sm:p-6">
        <h2 className="mb-3 text-base font-semibold">{t.profile.account}</h2>
        <p className="font-medium">{session.user.name}</p>
        <p className="mt-1 flex items-center gap-2 text-sm text-muted" dir="ltr">
          {session.user.email}
          {session.user.emailVerified && (
            <span className="chip bg-success/10 text-success" dir="auto">
              <BadgeCheck className="size-3.5" aria-hidden /> {t.profile.emailVerified}
            </span>
          )}
        </p>
      </section>
      <section className="card p-5 sm:p-8">
        <PreferencesForm
          t={t}
          locale={locale}
          onSave={savePreferencesAction}
          profile={{
            displayName: profile?.displayName ?? session.user.name,
            locale: profile?.locale ?? locale,
            theme: profile?.theme ?? "system",
            timezone: profile?.timezone ?? "Asia/Dubai",
            defaultCurrency: profile?.defaultCurrency ?? "AED",
            weekStartsOn: profile?.weekStartsOn ?? 1,
          }}
        />
      </section>
    </div>
  );
}
