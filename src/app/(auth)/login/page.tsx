import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { LoginForm } from "@/components/forms/AuthForms";
import { PasskeySignIn } from "@/components/forms/PasskeyUI";
import { getI18n } from "@/lib/i18n/server";
import { getCurrentSession } from "@/server/auth/session";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t.auth.signIn };
}

export default async function LoginPage() {
  const session = await getCurrentSession();
  if (session?.user.emailVerified) redirect("/app");
  const { t } = await getI18n();
  return (
    <>
      <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{t.auth.loginTitle}</h1>
      <p className="mb-8 mt-2 text-sm text-muted">{t.auth.loginSubtitle}</p>
      <Suspense>
        <LoginForm t={t.auth} tf={t.p5.twoFactor} />
      </Suspense>
      <PasskeySignIn t={t.p5.passkeys} />
      <p className="mt-8 text-center text-sm text-muted">
        {t.auth.noAccount}{" "}
        <Link href="/register" className="font-semibold text-accent-ink hover:underline">{t.auth.signUp}</Link>
      </p>
    </>
  );
}
