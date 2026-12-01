import Link from "next/link";
import { redirect } from "next/navigation";
import { RegisterForm } from "@/components/forms/AuthForms";
import { getI18n } from "@/lib/i18n/server";
import { getCurrentSession } from "@/server/auth/session";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t.auth.signUp };
}

export default async function RegisterPage() {
  const session = await getCurrentSession();
  if (session?.user.emailVerified) redirect("/app");
  const { t } = await getI18n();
  return (
    <>
      <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{t.auth.registerTitle}</h1>
      <p className="mb-8 mt-2 text-sm text-muted">{t.auth.registerSubtitle}</p>
      <RegisterForm t={t.auth} />
      <p className="mt-8 text-center text-sm text-muted">
        {t.auth.haveAccount}{" "}
        <Link href="/login" className="font-semibold text-accent-ink hover:underline">{t.auth.signIn}</Link>
      </p>
    </>
  );
}
