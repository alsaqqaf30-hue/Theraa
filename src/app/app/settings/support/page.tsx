import { DiagnosticsBundle } from "@/components/capture/AdviceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";
import { integrationHealth } from "@/server/services/support";

/** M25-F24: help, integration health with safe error codes and references, diagnostics bundle. */
export default async function SupportPage() {
  const session = await requirePageSession();
  const { t } = await getI18n();
  const S = t.p5.support;
  const health = await integrationHealth(session.user.id);
  const time = (s: string | null) => (s ? s.slice(0, 16).replace("T", " ") + " UTC" : "—");
  const chip = { off: "bg-surface-2", simulation: "bg-accent-soft text-accent-ink", ready: "bg-success/10 text-success", error: "bg-danger-soft text-danger" } as const;
  return (
    <div className="max-w-3xl space-y-6" data-testid="support-page">
      <PageHeader title={S.title} subtitle={S.subtitle} />
      <section className="card p-4">
        <h2 className="mb-2 font-semibold">{S.integrations}</h2>
        <ul className="divide-y divide-border text-sm">
          {health.map((h) => (
            <li key={h.key} className="space-y-1 py-3" data-testid="health-row" data-key={h.key} data-state={h.state}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{S.names[h.key]}</span>
                <span className={`chip ${chip[h.state]}`}>{S.states[h.state]}</span>
              </div>
              {h.missing.length > 0 && <p className="text-xs text-muted">{S.missing}: <span dir="ltr">{h.missing.join(", ")}</span></p>}
              {h.lastError && (
                <p className="text-xs text-danger" data-testid="health-error">
                  {S.lastError}: <span dir="ltr">{h.lastError.code}</span> · {S.reference}: <span dir="ltr" className="tabular">{h.lastError.reference.slice(0, 8)}</span> · {time(h.lastError.at)}
                </p>
              )}
              {h.lastSuccessAt && <p className="text-xs text-muted">{S.lastOk}: {time(h.lastSuccessAt)}</p>}
            </li>
          ))}
        </ul>
      </section>
      <section className="card p-4">
        <h2 className="mb-2 font-semibold">{S.help}</h2>
        <ul className="list-disc space-y-1 ps-5 text-sm">{S.helpItems.map((x) => <li key={x}>{x}</li>)}</ul>
      </section>
      <DiagnosticsBundle t={t.p5} />
    </div>
  );
}
