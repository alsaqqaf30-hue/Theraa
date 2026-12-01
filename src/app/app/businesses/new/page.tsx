import { BusinessForm } from "@/components/forms/WorkspaceForms";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t.business.newTitle };
}

export default async function NewBusinessPage() {
  await requirePageSession();
  const { locale, t } = await getI18n();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={t.business.newTitle} subtitle={t.business.newSubtitle} />
      <div className="card p-5 sm:p-8">
        <BusinessForm t={t} locale={locale} />
      </div>
    </div>
  );
}
