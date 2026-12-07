import { MailCheck } from "lucide-react";
import Link from "next/link";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";

export default async function CheckEmailPage({ searchParams }: { searchParams: Promise<{ email?: string }> }) {
  const { t } = await getI18n();
  const { email = "" } = await searchParams;
  const isDevOutbox = process.env.MAIL_TRANSPORT === "dev-outbox";
  return (
    <div className="text-center">
      <span className="mx-auto mb-6 flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent-ink">
        <MailCheck className="size-7" aria-hidden />
      </span>
      <h1 className="text-2xl font-bold">{t.auth.checkEmailTitle}</h1>
      <p className="mt-3 text-sm text-muted">
        {fmt(t.auth.checkEmailBody, { email: email.slice(0, 254) })}
      </p>
      {isDevOutbox && process.env.LOCAL_MAILBOX === "true" ? (
        <Link href="/local-mail" className="btn-primary mt-6 w-full" data-testid="local-mail-link">{t.auth.localMailLink}</Link>
      ) : (
        isDevOutbox && <p className="mt-4 rounded-xl bg-surface-2 px-4 py-3 text-xs text-muted">{t.auth.devOutboxNote}</p>
      )}
      <Link href="/login" className="btn-secondary mt-8 w-full">{t.auth.backToLogin}</Link>
    </div>
  );
}
