import Link from "next/link";
import { CaptureComposer, DraftCard, ReminderBanner, VoidButton } from "@/components/capture/CaptureUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { Money, isCurrencyCode } from "@/lib/money";
import { listDrafts } from "@/server/services/capture";
import { listTransactions } from "@/server/services/ledger";
import { openInAppReminder } from "@/server/services/reminders";
import { getPageWorkspace } from "../access";
import { captureOptionsView } from "../capture-options";

const money = (minor: bigint | null, currency: string | null, locale: "ar" | "en") =>
  minor !== null && currency && isCurrencyCode(currency) ? Money.ofMinor(minor, currency).format(locale) : "—";

export default async function TransactionsPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ text?: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ locale, t }, sp] = await Promise.all([getI18n(), searchParams]);
  const p5 = t.p5;
  const canWrite = ctx.permissions.has("transactions:write");
  const [options, drafts, txns, reminder] = await Promise.all([captureOptionsView(ctx, locale), listDrafts(ctx), listTransactions(ctx, { limit: 50 }), openInAppReminder(ctx.userId)]);
  const catLabel = (id: string | null) => options.categories.find((c) => c.id === id)?.label.replace(/^— /, "") ?? "—";

  return (
    <div className="space-y-6" data-testid="transactions-page">
      <PageHeader title={t.nav.transactions} />
      {reminder && canWrite && <ReminderBanner t={p5} runId={reminder.id} workspaceId={ctx.tenantId} />}
      {canWrite && (
        <>
          {options.accounts.length === 0 && (
            <p className="card p-4 text-sm" data-testid="no-accounts">
              {p5.capture.noAccounts}{" "}
              <Link href={`/app/w/${ctx.tenantId}/accounts`} className="font-semibold underline">{p5.capture.addAccount}</Link>
            </p>
          )}
          <CaptureComposer t={p5} workspaceId={ctx.tenantId} options={options} initialText={sp.text?.slice(0, 500)} />
        </>
      )}

      <section className="space-y-3" aria-labelledby="drafts-h">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="drafts-h" className="text-lg font-semibold">{p5.drafts.title}</h2>
          <p className="text-xs text-muted">{p5.drafts.notCounted}</p>
        </div>
        {drafts.length === 0 ? (
          <p className="card p-4 text-sm text-muted" data-testid="drafts-empty">{p5.drafts.empty}</p>
        ) : (
          <ul className="grid gap-3 lg:grid-cols-2" data-testid="draft-list">
            {drafts.map((d) => (
              <li key={d.id}>
                <DraftCard
                  t={p5}
                  workspaceId={ctx.tenantId}
                  options={options}
                  label={`${p5.kinds[d.kind]} · ${money(d.amountMinor, d.currency, locale)} · ${d.date ?? "—"} · ${catLabel(d.categoryId)}${d.description ? ` · ${d.description}` : ""}`}
                  draft={{ id: d.id, channel: d.channel, version: d.version, kind: d.kind, amount: d.amount, currency: d.currency, date: d.date, categoryId: d.categoryId, financialAccountId: d.financialAccountId, description: d.description, fxRate: d.fxRate }}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="txn-h">
        <h2 id="txn-h" className="text-lg font-semibold">{p5.transactions.title}</h2>
        {txns.length === 0 ? (
          <p className="card p-4 text-sm text-muted" data-testid="txn-empty">{p5.transactions.empty}</p>
        ) : (
          <ul className="card divide-y divide-border" data-testid="txn-list">
            {txns.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-4 text-sm" data-testid="txn-row" data-status={x.status}>
                <span className="tabular w-24 text-muted" dir="ltr">{x.date}</span>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{(locale === "ar" ? x.categoryNameAr : x.categoryNameEn) ?? "—"}</span>
                  {x.description && <span className="text-muted"> · {x.description}</span>}
                  <span className="block text-xs text-muted">
                    {x.accountName ?? "—"} · {p5.channels[(x.channel ?? "manual") as keyof typeof p5.channels] ?? x.channel}
                  </span>
                </span>
                <span className={`tabular font-semibold ${x.status === "void" ? "text-muted line-through" : x.kind === "income" ? "text-success" : ""}`} data-testid="txn-amount">
                  {x.kind === "income" ? "+" : "−"}{money(x.amountMinor, x.currency, locale)}
                </span>
                <span className="chip bg-surface-2 text-muted">{p5.transactions.status[x.status as keyof typeof p5.transactions.status]}</span>
                {x.status === "posted" && ctx.permissions.has("transactions:void") && <VoidButton t={p5} workspaceId={ctx.tenantId} transactionId={x.id} />}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
