import { Briefcase, Info, User } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";
import { getCombinedView } from "@/server/services/combined";

export default async function CombinedPage({ searchParams }: { searchParams: Promise<{ scope?: string }> }) {
  const session = await requirePageSession();
  const scope = (await searchParams).scope === "businesses" ? "businesses" : "all";
  const [{ t }, view] = await Promise.all([getI18n(), getCombinedView(session.user.id, scope)]);
  return (
    <div className="space-y-6" data-testid="combined-view" data-scope={scope}>
      <PageHeader
        title={scope === "businesses" ? t.combined.titleBusinesses : t.combined.title}
        subtitle={t.combined.subtitle}
        actions={
          <div className="flex rounded-xl border border-border bg-surface-2 p-1 text-sm">
            {(["all", "businesses"] as const).map((s) => (
              <Link key={s} href={`/app/combined?scope=${s}`} aria-current={scope === s ? "page" : undefined} className={`rounded-lg px-3 py-1.5 ${scope === s ? "bg-surface font-semibold shadow-card" : "text-muted"}`}>
                {s === "all" ? t.combined.scopeAll : t.combined.scopeBusinesses}
              </Link>
            ))}
          </div>
        }
      />
      <section className="card p-5 sm:p-6" aria-labelledby="figures-h">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="figures-h" className="text-base font-semibold">{t.combined.figuresTitle}</h2>
          <span className="chip bg-accent-soft text-accent-ink">{t.common.notAvailableYet} · {t.common.checkpoint} C</span>
        </div>
        <p className="text-sm text-muted" data-testid="combined-figures-notice">{t.combined.figuresNotice}</p>
        <p className="mt-3 flex items-center gap-2 text-xs text-muted">
          <Info className="size-3.5" aria-hidden />
          {t.combined.disclaimer}
        </p>
      </section>
      <section className="card p-5 sm:p-6" aria-labelledby="included-h">
        <h2 id="included-h" className="mb-3 text-base font-semibold">
          {t.combined.included} <span className="tabular text-muted">({view.workspaces.length})</span>
        </h2>
        {view.workspaces.length === 0 ? (
          <p className="text-sm text-muted">{t.combined.none}</p>
        ) : (
          <ul className="divide-y divide-border" data-testid="combined-workspaces">
            {view.workspaces.map((w) => (
              <li key={w.id}>
                <Link href={`/app/w/${w.id}`} className="flex items-center gap-3 py-3 hover:opacity-80">
                  <span className="flex size-9 items-center justify-center rounded-xl bg-surface-2 text-muted">
                    {w.kind === "business" ? <Briefcase className="size-4" aria-hidden /> : <User className="size-4" aria-hidden />}
                  </span>
                  <span className="flex-1 text-sm font-medium">{w.displayName}</span>
                  <span className="chip bg-surface-2 text-muted">{w.kind === "business" ? t.workspace.businessBadge : t.workspace.personalBadge}</span>
                  <span className="tabular text-xs text-muted">{w.baseCurrency}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
