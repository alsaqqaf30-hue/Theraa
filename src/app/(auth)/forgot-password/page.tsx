import Link from "next/link";
import { ForgotPasswordForm } from "@/components/forms/AuthForms";
import { getI18n } from "@/lib/i18n/server";

export default async function ForgotPasswordPage() {
  const { t } = await getI18n();
  return (
    <>
      <h1 className="text-2xl font-bold">{t.auth.forgotTitle}</h1>
      <p className="mb-8 mt-2 text-sm text-muted">{t.auth.forgotSubtitle}</p>
      <ForgotPasswordForm t={t.auth} />
      <Link href="/login" className="mt-8 block text-center text-sm font-semibold text-accent-ink hover:underline">{t.auth.backToLogin}</Link>
    </>
  );
}
