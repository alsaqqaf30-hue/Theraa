import Link from "next/link";
import { ActionButton, JsonForm } from "@/components/capture/BizFinanceUI";
import { SmsCapture } from "@/components/capture/SmsCapture";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { listExtractions } from "@/server/services/sms";
import { getPageWorkspace } from "../access";

function Conf({ c, t }: { c: "high" | "medium" | "low" | null; t: Record<"high" | "medium" | "low", string> }) {
  if (!c) return null;
  return <span className={`chip ms-1 text-[10px] ${c === "high" ? "bg-surface-2" : "bg-danger-soft text-danger"}`} data-testid={`conf-${c}`}>{t[c]}</span>;
}

/** Bank SMS / screenshot alerts (M08) → reviewable drafts. */
export default async function SmsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { t } = await getI18n();
  const S = t.p5.sms;
  const ws = ctx.tenantId;
  if (!ctx.permissions.has("transactions:write")) {
    return (
      <div className="space-y-6">
        <PageHeader title={S.title} />
        <p className="card p-4 text-sm">{t.ops.noAccess}</p>
      </div>
    );
  }
  const { items, retentionDays } = await listExtractions(ctx);
  const U = (v: string | null) => v ?? <span className="text-muted">{S.unknownField}</span>;
  return (
    <div className="space-y-6" data-testid="sms-page">
      <PageHeader title={S.title} subtitle={S.subtitle} />
      <section className="card space-y-2 p-4">
        <SmsCapture t={t.p5} ws={ws} />
        <p className="text-xs text-muted">{S.privacy}</p>
      </section>
      <section className="card space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{S.recent}</h2>
          <Link href={`/app/w/${ws}/transactions`} className="btn-secondary text-xs" data-testid="sms-review-drafts">{S.reviewDrafts}</Link>
        </div>
        {items.length === 0 ? (
          <p className="text-sm text-muted">{S.none}</p>
        ) : (
          <ul className="space-y-3" data-testid="sms-list">
            {items.map((x) => (
              <li key={x.id} className="rounded-lg border border-border p-3 text-sm" data-testid="sms-item" data-kind={x.kind} data-status={x.status}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{S.kind[x.kind as keyof typeof S.kind] ?? x.kind}</span>
                  <span className="chip bg-surface-2" data-testid="sms-status">{S.status[x.status as keyof typeof S.status] ?? x.status}</span>
                </div>
                {x.snippet && <p className="mt-1 text-xs text-muted" dir="auto" data-testid="sms-snippet">{x.snippet}</p>}
                {x.kind !== "otp" && x.kind !== "unknown" && (
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-5">
                    <div><dt className="text-muted">{S.amount}</dt><dd className="tabular" dir="ltr" data-testid="sms-amount">{x.fields.amount ? `${x.fields.amount} ${x.fields.currency ?? ""}` : U(null)}<Conf c={x.fields.confidence.amount} t={S.conf} /></dd></div>
                    <div><dt className="text-muted">{S.merchant}</dt><dd data-testid="sms-merchant">{U(x.fields.merchant)}<Conf c={x.fields.confidence.merchant} t={S.conf} /></dd></div>
                    <div><dt className="text-muted">{S.last4}</dt><dd className="tabular" dir="ltr" data-testid="sms-last4">{U(x.fields.last4)}</dd></div>
                    <div><dt className="text-muted">{S.date}</dt><dd className="tabular" dir="ltr" data-testid="sms-date">{U(x.fields.date)}<Conf c={x.fields.confidence.date} t={S.conf} /></dd></div>
                    <div><dt className="text-muted">{S.reference}</dt><dd className="tabular" dir="ltr">{U(x.fields.reference)}</dd></div>
                  </dl>
                )}
                {x.status === "needs_review" && S.guidance[x.kind as keyof typeof S.guidance] && <p className="mt-2 text-xs">{S.guidance[x.kind as keyof typeof S.guidance]}</p>}
                <div className="mt-2 flex flex-wrap gap-2">
                  {x.status === "needs_account" &&
                    x.candidates.map((c) => <ActionButton key={c.id} t={t.p5} path={`/workspaces/${ws}/sms/${x.id}/account`} body={{ accountId: c.id }} label={`${S.choose}: ${c.name}`} testId={`sms-choose-${c.id}`} />)}
                  <ActionButton t={t.p5} path={`/workspaces/${ws}/sms/${x.id}`} method="DELETE" label={S.dismiss} testId="sms-dismiss" />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {ctx.permissions.has("workspace:update") && (
        <section className="card p-4">
          <JsonForm t={t.p5} path={`/workspaces/${ws}/sms/retention`} method="PUT" testId="sms-retention" submit={S.save} fields={[{ name: "retentionDays", label: S.retention, type: "int", initial: String(retentionDays) }]} />
        </section>
      )}
    </div>
  );
}
