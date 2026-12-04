import { Suspense } from "react";
import { ResetPasswordForm } from "@/components/forms/AuthForms";
import { getI18n } from "@/lib/i18n/server";

export default async function ResetPasswordPage() {
  const { t } = await getI18n();
  return (
    <>
      <h1 className="mb-8 text-2xl font-bold">{t.auth.resetTitle}</h1>
      <Suspense>
        <ResetPasswordForm t={t.auth} />
      </Suspense>
    </>
  );
}
