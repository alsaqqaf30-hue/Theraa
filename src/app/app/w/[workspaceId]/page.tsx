import { Briefcase, User } from "lucide-react";
import { DashboardBody } from "./DashboardBody";
import { getI18n } from "@/lib/i18n/server";
import { getWorkspaceDetail } from "@/server/services/workspaces";
import { getPageWorkspace } from "./access";

export default async function WorkspaceOverview({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const sp = await searchParams;
  const [{ locale, t }, ws] = await Promise.all([getI18n(), getWorkspaceDetail(ctx)]);
  const created = new Intl.DateTimeFormat(locale === "ar" ? "ar-AE" : "en-AE", { dateStyle: "medium", timeZone: ws.timezone }).format(new Date(ws.createdAt));
  const isBiz = ws.kind === "business";
  const facts = [
    { k: t.workspace.baseCurrency, v: ws.baseCurrency },
    { k: t.workspace.timezone, v: ws.timezone },
    { k: t.workspace.fiscalYearStart, v: t.months[ws.fiscalYearStartMonth - 1] },
    { k: t.workspace.role, v: t.workspace.roles[ctx.role] },
    { k: t.workspace.created, v: created },
  ];
  return (
    <div className="space-y-6" data-testid="workspace-overview" data-workspace-kind={ws.kind}>
      <header className="flex flex-wrap items-center gap-4">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-brand text-gold">
          {isBiz ? <Briefcase className="size-6" aria-hidden /> : <User className="size-6" aria-hidden />}
        </span>
        <div className="min-w-0">
          <span className={`chip ${isBiz ? "bg-accent-soft text-accent-ink" : "bg-surface-2 text-muted"}`}>{isBiz ? t.workspace.businessBadge : t.workspace.personalBadge}</span>
          <h1 className="mt-1 truncate text-2xl font-bold tracking-tight sm:text-[28px]" data-testid="workspace-title">{ws.displayName}</h1>
          {ws.business && ws.business.legalName !== ws.displayName && <p className="text-sm text-muted">{ws.business.legalName}</p>}
        </div>
      </header>

      <DashboardBody ctx={ctx} workspaceId={ws.id} sp={sp} />

      <div className="grid gap-6 lg:grid-cols-5">
        <section aria-labelledby="facts-h" className="card p-5 sm:p-6 lg:col-span-5">
          <h2 id="facts-h" className="mb-4 text-base font-semibold">{t.nav.workspaceSettings}</h2>
          <dl className="divide-y divide-border text-sm">
            {facts.map((f) => (
              <div key={f.k} className="flex items-center justify-between gap-4 py-2.5">
                <dt className="text-muted">{f.k}</dt>
                <dd className="font-medium" dir="auto">{f.v}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}
