import Link from "next/link";
import { CaptureComposer, DraftCard, ReminderBanner, VoidButton } from "@/components/capture/CaptureUI";
import { BulkBar, DuplicateReview, TxnTags } from "@/components/capture/TagsUI";
import { TransferForm, TxnActions } from "@/components/capture/TxnOps";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { todayIn } from "@/lib/capture/parse";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { Money, isCurrencyCode } from "@/lib/money";
import { listDrafts } from "@/server/services/capture";
import { workspaceMoneySettings } from "@/server/services/ledger";
import { searchTransactions, TXN_SORTS } from "@/server/services/ledger-ops";
import { openInAppReminder } from "@/server/services/reminders";
import { findDuplicates } from "@/server/services/txn-meta";
import { transactionQuerySchema } from "@/server/validation/capture";
import { getPageWorkspace } from "../access";
import { captureOptionsView } from "../capture-options";

const money = (minor: bigint | null, currency: string | null, locale: "ar" | "en") =>
  minor !== null && currency && isCurrencyCode(currency) ? Money.ofMinor(minor, currency).format(locale) : "—";

type SP = Record<string, string | undefined>;

export default async function TransactionsPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<SP> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ locale, t }, sp] = await Promise.all([getI18n(), searchParams]);
  const p5 = t.p5;
  const ops = t.ops;
  const can = (p: Parameters<typeof ctx.permissions.has>[0]) => ctx.permissions.has(p);
  const canWrite = can("transactions:write");
  const canRead = can("transactions:read");
  const canPost = can("transactions:post");
  const filters = Object.fromEntries(Object.entries(sp).filter(([k, v]) => k !== "text" && v));
  const parsed = transactionQuerySchema.safeParse(filters);
  const query = parsed.success ? parsed.data : {};
  const [options, drafts, result, reminder, settings, dups] = await Promise.all([
    captureOptionsView(ctx, locale),
    listDrafts(ctx),
    canRead ? searchTransactions(ctx, query) : Promise.resolve(null),
    openInAppReminder(ctx.userId),
    workspaceMoneySettings(ctx),
    canRead ? findDuplicates(ctx) : Promise.resolve([]),
  ]);
  const today = todayIn(settings.timezone);
  const catLabel = (id: string | null) => options.categories.find((c) => c.id === id)?.label.replace(/^— /, "") ?? "—";
  const pageHref = (page: number) => {
    const q = new URLSearchParams({ ...(filters as Record<string, string>), page: String(page) });
    return `/app/w/${ctx.tenantId}/transactions?${q.toString()}`;
  };
  const sign = (kind: string) => (kind === "income" || kind === "refund" ? "+" : kind === "transfer" ? "" : "−");

  return (
    <div className="space-y-6" data-testid="transactions-page">
      <PageHeader title={t.nav.transactions} />
      {reminder && canWrite && <ReminderBanner t={p5} runId={reminder.id} workspaceId={ctx.tenantId} />}
      {canWrite && (
        <>
          {options.accounts.length === 0 && (
            <p className="card p-4 text-sm" data-testid="no-accounts">
              {p5.capture.noAccounts}{" "}
              {can("accounts:write") && <Link href={`/app/w/${ctx.tenantId}/accounts`} className="font-semibold underline">{p5.capture.addAccount}</Link>}
            </p>
          )}
          <CaptureComposer t={p5} ops={ops} workspaceId={ctx.tenantId} options={options} initialText={sp.text?.slice(0, 500)} />
          {!canPost && <p className="card p-4 text-sm" data-testid="approval-hint">{ops.approval.hint}</p>}
        </>
      )}
      {canPost && options.accounts.length > 1 && <TransferForm t={p5} ops={ops} workspaceId={ctx.tenantId} options={options} today={today} />}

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
                  ops={ops}
                  canPost={canPost}
                  workspaceId={ctx.tenantId}
                  options={options}
                  label={`${p5.kinds[d.kind]} · ${money(d.amountMinor, d.currency, locale)} · ${d.date ?? "—"} · ${d.splits && d.splits.length > 1 ? d.splits.map((s) => catLabel(s.categoryId)).join(" + ") : catLabel(d.categoryId)}${d.description ? ` · ${d.description}` : ""}`}
                  draft={{ id: d.id, channel: d.channel, version: d.version, kind: d.kind, amount: d.amount, currency: d.currency, date: d.date, categoryId: d.categoryId, financialAccountId: d.financialAccountId, description: d.description, fxRate: d.fxRate, splits: d.splits }}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <DuplicateReview
        t={p5}
        workspaceId={ctx.tenantId}
        canWrite={canWrite}
        groups={dups.map((g) => ({
          key: g.key,
          items: g.items.map((x) => ({
            id: x.id,
            date: x.date,
            description: x.description,
            amount: money(x.amountMinor, x.currency, locale),
            account: x.accountName ?? "—",
            category: (locale === "ar" ? x.categoryNamesAr : x.categoryNamesEn).join(" + ") || "—",
            channel: p5.channels[(x.channel ?? "manual") as keyof typeof p5.channels] ?? x.channel ?? "",
          })),
        }))}
      />

      {result && (
        <section className="space-y-3" aria-labelledby="txn-h">
          <h2 id="txn-h" className="text-lg font-semibold">{p5.transactions.title}</h2>
          <form method="get" className="card grid gap-3 p-4 sm:grid-cols-4" data-testid="txn-filters" aria-label={ops.search.title}>
            <div className="sm:col-span-2">
              <label className="field-label" htmlFor="f-q">{ops.search.q}</label>
              <input id="f-q" name="q" className="field-input" defaultValue={sp.q ?? ""} maxLength={100} data-testid="filter-q" />
            </div>
            <div>
              <label className="field-label" htmlFor="f-from">{ops.search.from}</label>
              <input id="f-from" name="from" type="date" className="field-input text-start" dir="ltr" defaultValue={sp.from ?? ""} />
            </div>
            <div>
              <label className="field-label" htmlFor="f-to">{ops.search.to}</label>
              <input id="f-to" name="to" type="date" className="field-input text-start" dir="ltr" defaultValue={sp.to ?? ""} />
            </div>
            <div>
              <label className="field-label" htmlFor="f-account">{ops.search.account}</label>
              <select id="f-account" name="accountId" className="field-input appearance-auto" defaultValue={sp.accountId ?? ""} data-testid="filter-account">
                <option value="">{ops.search.all}</option>
                {options.accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="f-category">{ops.search.category}</label>
              <select id="f-category" name="categoryId" className="field-input appearance-auto" defaultValue={sp.categoryId ?? ""}>
                <option value="">{ops.search.all}</option>
                {options.categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="f-kind">{ops.search.kind}</label>
              <select id="f-kind" name="kind" className="field-input appearance-auto" defaultValue={sp.kind ?? ""} data-testid="filter-kind">
                <option value="">{ops.search.all}</option>
                {(["expense", "income", "transfer", "refund"] as const).map((k) => (
                  <option key={k} value={k}>{ops.kinds[k]}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="f-status">{ops.search.status}</label>
              <select id="f-status" name="status" className="field-input appearance-auto" defaultValue={sp.status ?? ""}>
                <option value="">{ops.search.all}</option>
                {(["posted", "void", "reconciled"] as const).map((k) => (
                  <option key={k} value={k}>{p5.transactions.status[k]}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="f-min">{ops.search.min}</label>
              <input id="f-min" name="minAmount" className="field-input tabular text-start" dir="ltr" inputMode="decimal" defaultValue={sp.minAmount ?? ""} data-testid="filter-min" />
            </div>
            <div>
              <label className="field-label" htmlFor="f-max">{ops.search.max}</label>
              <input id="f-max" name="maxAmount" className="field-input tabular text-start" dir="ltr" inputMode="decimal" defaultValue={sp.maxAmount ?? ""} data-testid="filter-max" />
            </div>
            <div>
              <label className="field-label" htmlFor="f-tag">{p5.tags.filter}</label>
              <input id="f-tag" name="tag" className="field-input" defaultValue={sp.tag ?? ""} maxLength={31} data-testid="filter-tag" />
            </div>
            <div>
              <label className="field-label" htmlFor="f-sort">{ops.search.sort}</label>
              <select id="f-sort" name="sort" className="field-input appearance-auto" defaultValue={sp.sort ?? "date_desc"} data-testid="filter-sort">
                {TXN_SORTS.map((s) => (
                  <option key={s} value={s}>{ops.search.sorts[s]}</option>
                ))}
              </select>
            </div>
            <div className="flex items-end gap-2">
              <button type="submit" className="btn-primary" data-testid="filter-apply">{ops.search.apply}</button>
              <Link href={`/app/w/${ctx.tenantId}/transactions`} className="btn-ghost">{ops.search.reset}</Link>
            </div>
          </form>
          <p className="text-xs text-muted" data-testid="txn-count">{fmt(ops.search.results, { total: String(result.total), page: String(result.page), pages: String(result.pages) })}</p>
          {result.items.length === 0 ? (
            <p className="card p-4 text-sm text-muted" data-testid="txn-empty">{Object.keys(filters).length ? ops.search.noResults : p5.transactions.empty}</p>
          ) : (
            <>
            {canWrite && <BulkBar t={p5} workspaceId={ctx.tenantId} categories={options.categories.map((c) => ({ id: c.id, label: c.label }))} canRecategorize={canPost && can("transactions:void")} />}
            <ul className="card divide-y divide-border" data-testid="txn-list">
              {result.items.map((x) => {
                const cats = locale === "ar" ? x.categoryNamesAr : x.categoryNamesEn;
                const refundable = x.kind === "expense" && x.status === "posted" && x.amountMinor > x.refundedMinor ? money(x.amountMinor - x.refundedMinor, x.currency, locale) : null;
                return (
                  <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-4 text-sm" data-testid="txn-row" data-status={x.status} data-kind={x.kind}>
                    {canWrite && x.status !== "void" && (
                      <input type="checkbox" form="bulk-form" name="ids" value={x.id} aria-label={p5.bulk.select} className="size-4" data-testid="txn-select" />
                    )}
                    <span className="tabular w-24 text-muted" dir="ltr">{x.date}</span>
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{x.kind === "transfer" ? ops.kinds.transfer : cats.length ? cats.join(" + ") : "—"}</span>
                      {x.kind === "refund" && <span className="chip ms-2 bg-surface-2 text-muted">{ops.kinds.refund}</span>}
                      {x.description && <span className="text-muted"> · {x.description}</span>}
                      <span className="block text-xs text-muted">
                        {x.kind === "transfer" ? `${x.accountName ?? "—"} → ${x.toAccountName ?? "—"}` : (x.accountName ?? "—")} · {p5.channels[(x.channel ?? "manual") as keyof typeof p5.channels] ?? x.channel}
                        {x.refundedMinor > 0n && ` · ${fmt(ops.refund.refunded, { amount: money(x.refundedMinor, x.currency, locale) })}`}
                      </span>
                      <TxnTags t={p5} workspaceId={ctx.tenantId} id={x.id} tags={x.tags} notes={x.notes} canEdit={canWrite && x.status !== "void"} />
                    </span>
                    <span className={`tabular font-semibold ${x.status === "void" ? "text-muted line-through" : x.kind === "income" || x.kind === "refund" ? "text-success" : ""}`} data-testid="txn-amount">
                      {sign(x.kind)}{money(x.amountMinor, x.currency, locale)}
                    </span>
                    <span className="chip bg-surface-2 text-muted">{p5.transactions.status[x.status as keyof typeof p5.transactions.status]}</span>
                    {x.status === "posted" && (
                      <TxnActions
                        t={p5}
                        ops={ops}
                        workspaceId={ctx.tenantId}
                        options={options}
                        today={today}
                        txn={{ id: x.id, kind: x.kind, refundable, currency: x.currency }}
                        canEdit={canPost && can("transactions:void")}
                        canRefund={canPost}
                      />
                    )}
                    {x.status === "posted" && can("transactions:void") && <VoidButton t={p5} workspaceId={ctx.tenantId} transactionId={x.id} />}
                  </li>
                );
              })}
            </ul>
            </>
          )}
          {result.pages > 1 && (
            <nav className="flex items-center justify-between gap-2" aria-label="pagination" data-testid="txn-pagination">
              {result.page > 1 ? <Link className="btn-secondary" href={pageHref(result.page - 1)} data-testid="page-prev">{ops.search.prev}</Link> : <span />}
              {result.page < result.pages ? <Link className="btn-secondary" href={pageHref(result.page + 1)} data-testid="page-next">{ops.search.next}</Link> : <span />}
            </nav>
          )}
        </section>
      )}
    </div>
  );
}
