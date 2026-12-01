import { Briefcase } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { OnboardingForm } from "@/components/forms/WorkspaceForms";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";
import { listWorkspacesForUser } from "@/server/services/workspaces";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t.onboarding.title };
}

export default async function OnboardingPage() {
  const session = await requirePageSession();
  const workspaces = await listWorkspacesForUser(session.user.id);
  const personal = workspaces.find((w) => w.kind === "personal");
  if (personal) redirect(`/app/w/${personal.id}`);
  const { locale, t } = await getI18n();
  return (
    <div className="mx-auto max-w-2xl">
      <p className="text-sm font-semibold text-accent-ink">{t.onboarding.welcomeTitle}</p>
      <h1 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">{t.onboarding.title}</h1>
      <p className="mb-8 mt-2 text-sm text-muted">{t.onboarding.subtitle}</p>
      <div className="card p-5 sm:p-8">
        <OnboardingForm t={t} locale={locale} defaultName={session.user.name} />
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-border-strong p-5 text-sm">
        <Briefcase className="size-5 text-muted" aria-hidden />
        <span className="text-muted">{t.onboarding.orBusiness}</span>
        <Link href="/app/businesses/new" className="font-semibold text-accent-ink hover:underline">{t.onboarding.createBusinessInstead}</Link>
      </div>
    </div>
  );
}
