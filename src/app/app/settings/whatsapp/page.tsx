import { SimulationBadge, WhatsAppLink, WhatsAppSimulator } from "@/components/capture/ChannelSettings";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";
import { getIdentity, recentChannelLog, whatsappMode } from "@/server/services/whatsapp";
import { writableWorkspaces } from "../channel-helpers";

export default async function WhatsAppPage() {
  const session = await requirePageSession();
  const { t } = await getI18n();
  const p5 = t.p5;
  const identity = await getIdentity(session.user.id);
  const mode = whatsappMode();
  const log = await recentChannelLog(identity?.id ?? null);
  const workspaces = await writableWorkspaces(session.user.id, { personal: t.workspace.personalBadge, business: t.workspace.businessBadge, household: t.workspace.householdBadge });
  const time = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");
  return (
    <div className="max-w-3xl space-y-6" data-testid="whatsapp-page" data-mode={mode}>
      <PageHeader title={p5.whatsapp.title} subtitle={p5.whatsapp.subtitle} />
      <p className={`card flex flex-wrap items-center gap-2 p-4 text-sm ${mode === "simulation" ? "border-accent" : ""}`}>
        {mode === "simulation" && <SimulationBadge t={p5} />}
        {mode === "simulation" ? p5.whatsapp.modeSimulation : p5.whatsapp.modeLive}
      </p>
      <WhatsAppLink
        t={p5}
        linked={identity?.phoneE164 ?? null}
        workspaces={workspaces}
        prefs={{ defaultTenantId: identity?.defaultTenantId ?? null, allowPreviews: identity?.allowPreviews ?? true, allowReminders: identity?.allowReminders ?? false, allowSummaries: identity?.allowSummaries ?? false }}
      />
      {mode === "simulation" && <WhatsAppSimulator t={p5} defaultFrom={identity?.phoneE164 ?? "+971500000101"} />}
      <section className="card grid gap-6 p-5 sm:grid-cols-2 sm:p-6" data-testid="wa-log">
        <div>
          <h2 className="mb-2 text-sm font-semibold">{p5.whatsapp.inbound}</h2>
          {log.inbound.length === 0 ? <p className="text-sm text-muted">{p5.whatsapp.none}</p> : (
            <ul className="space-y-1 text-xs" data-testid="wa-inbound">
              {log.inbound.map((e, i) => (
                <li key={i} className="tabular flex justify-between gap-2" dir="ltr"><span>{time(e.at)}</span><span>{e.type}</span><span className="font-semibold">{e.outcome}</span><span>{e.mode === "simulation" ? "sim" : "live"}</span></li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h2 className="mb-2 text-sm font-semibold">{p5.whatsapp.outbound}</h2>
          {log.outbound.length === 0 ? <p className="text-sm text-muted">{p5.whatsapp.none}</p> : (
            <ul className="space-y-1 text-xs" data-testid="wa-outbound">
              {log.outbound.map((e, i) => (
                <li key={i} className="tabular flex justify-between gap-2" dir="ltr"><span>{time(e.at)}</span><span>{e.purpose}</span><span className="font-semibold">{e.status}</span><span className={e.status === "failed" ? "text-danger" : ""}>{e.error ?? ""}{e.attempts > 1 ? ` ×${e.attempts}` : ""}</span></li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
