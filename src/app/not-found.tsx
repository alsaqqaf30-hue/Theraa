import Link from "next/link";
import { getI18n } from "@/lib/i18n/server";

export default async function NotFound() {
  const { t } = await getI18n();
  return (
    <div className="mx-auto flex min-h-[60dvh] max-w-md flex-col items-center justify-center px-4 text-center" data-testid="not-found">
      <p className="tabular text-5xl font-bold text-accent-ink">404</p>
      <p className="mt-4 text-sm text-muted">{t.workspace.notFound}</p>
      <Link href="/app" className="btn-secondary mt-6">{t.nav.overview}</Link>
    </div>
  );
}
