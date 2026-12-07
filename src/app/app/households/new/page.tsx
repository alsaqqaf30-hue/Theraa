import { HouseholdForm } from "@/components/forms/HouseholdUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";

export default async function NewHouseholdPage() {
  await requirePageSession();
  const { t } = await getI18n();
  const H = t.p5.household;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={H.newTitle} subtitle={H.newSubtitle} />
      <div className="card space-y-4 p-5 sm:p-8">
        <p className="text-sm text-muted">{H.privacyHint}</p>
        <HouseholdForm t={H} currencyLabel={t.workspace.baseCurrency} />
      </div>
    </div>
  );
}
