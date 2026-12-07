import Link from "next/link";
import { ActionButton } from "@/components/capture/BizFinanceUI";
import { ReceiptCapture } from "@/components/capture/ReceiptCapture";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { BASE_PATH } from "@/lib/base-path";
import { getI18n } from "@/lib/i18n/server";
import { listReceipts } from "@/server/services/receipts";
import { listCategories } from "@/server/services/workspaces";
import { getPageWorkspace } from "../access";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Receipts (M09): capture, read, match or draft, archive. */
export default async function ReceiptsPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ t, locale }, sp] = await Promise.all([getI18n(), searchParams]);
  const R = t.p5.receipts;
  const ws = ctx.tenantId;
  if (!ctx.permissions.has("transactions:write")) {
    return (
      <div className="space-y-6">
        <PageHeader title={R.title} />
        <p className="card p-4 text-sm">{t.ops.noAccess}</p>
      </div>
    );
  }
  const q = { q: sp.q?.slice(0, 100) || null, from: sp.from && DATE.test(sp.from) ? sp.from : null, to: sp.to && DATE.test(sp.to) ? sp.to : null };
  const list = await listReceipts(ctx, q);
  const cats = await listCategories(ctx);
  const catName = (id: string | null) => {
    const c = cats.find((x) => x.id === id);
    return c ? (locale === "ar" ? c.nameAr : c.nameEn) : null;
  };
  const qs = new URLSearchParams(Object.entries({ ...q, format: "csv" }).filter(([, v]) => v) as [string, string][]).toString();
  const N = ({ v, id }: { v: string | null; id?: string }) => <span className="tabular" dir="ltr" data-testid={id}>{v ?? "—"}</span>;
  return (
    <div className="space-y-6" data-testid="receipts-page">
      <PageHeader title={R.title} subtitle={R.subtitle} />
      <section className="card space-y-2 p-4">
        <ReceiptCapture t={t.p5} ws={ws} />
        <p className="text-xs text-muted">{R.notStored}</p>
      </section>
      <section className="card space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{R.archive}</h2>
          {ctx.permissions.has("data:export") && <a href={`${BASE_PATH}/api/v1/workspaces/${ws}/receipts?${qs}`} className="btn-secondary text-xs" data-testid="rcpt-export">{R.export}</a>}
        </div>
        <form method="get" className="flex flex-wrap items-end gap-2 text-sm">
          <input name="q" defaultValue={q.q ?? ""} placeholder={R.search} className="input" data-testid="rcpt-search" />
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{R.from}</span><input type="date" name="from" defaultValue={q.from ?? ""} className="input" /></label>
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{R.to}</span><input type="date" name="to" defaultValue={q.to ?? ""} className="input" /></label>
          <button className="btn-secondary" data-testid="rcpt-search-go">{R.apply}</button>
        </form>
        {list.length === 0 ? (
          <p className="text-sm text-muted">{R.none}</p>
        ) : (
          <ul className="space-y-3" data-testid="rcpt-list">
            {list.map((r) => {
              const f = r.fields;
              return (
                <li key={r.id} className="rounded-lg border border-border p-3 text-sm" data-testid="rcpt-item" data-status={r.status}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium" data-testid="rcpt-merchant">{f.merchant ?? R.unknown}</span>
                    <span className="chip bg-surface-2" data-testid="rcpt-status">{R.status[r.status as keyof typeof R.status] ?? r.status}</span>
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4 lg:grid-cols-8">
                    <div><dt className="text-muted">{R.date}</dt><dd><N v={f.date} id="rcpt-date" /></dd></div>
                    <div><dt className="text-muted">{R.ref}</dt><dd><N v={f.reference} /></dd></div>
                    <div><dt className="text-muted">{R.subtotal}</dt><dd><N v={f.subtotal} id="rcpt-subtotal" /></dd></div>
                    <div><dt className="text-muted">{R.vat}</dt><dd><N v={f.vat} id="rcpt-vat" /></dd></div>
                    <div><dt className="text-muted">{R.tip}</dt><dd><N v={f.tip} /></dd></div>
                    <div><dt className="text-muted">{R.discount}</dt><dd><N v={f.discount} /></dd></div>
                    <div><dt className="text-muted">{R.total}</dt><dd className="font-semibold"><N v={f.gross ? `${f.gross} ${r.currency ?? ""}` : null} id="rcpt-total" /></dd></div>
                  </dl>
                  <div className="mt-2 flex flex-wrap gap-2 text-xs">
                    {f.checks.totalsOk === true && <span className="chip bg-surface-2 text-success" data-testid="rcpt-ok">{R.ok}</span>}
                    {f.checks.totalsOk === false && <span className="chip bg-danger-soft text-danger">{R.mismatch}</span>}
                    {f.checks.itemsOk === false && <span className="chip bg-danger-soft text-danger">{R.itemsMismatch}</span>}
                    {f.checks.notes.includes("currency_assumed") && <span className="chip bg-surface-2">{R.assumedCurrency}</span>}
                    {r.suggestedCategoryId && <span className="chip bg-surface-2" data-testid="rcpt-category">{R.suggested}: {catName(r.suggestedCategoryId)} ({R.reason[r.suggestionReason as keyof typeof R.reason] ?? ""})</span>}
                  </div>
                  {f.items.length > 0 && (
                    <details className="mt-2 text-xs">
                      <summary className="cursor-pointer">{R.items} ({f.items.length})</summary>
                      <ul className="mt-1 space-y-0.5">{f.items.map((i, k) => <li key={k} className="flex justify-between gap-2"><span>{i.quantity ? `${i.quantity} × ` : ""}{i.description}</span><N v={i.amount} /></li>)}</ul>
                    </details>
                  )}
                  {r.status === "match_suggested" && (
                    <div className="mt-2 space-y-1">
                      <p className="text-xs font-medium">{R.candidates}</p>
                      {r.candidates.map((c) => (
                        <div key={c.id} className="flex flex-wrap items-center gap-2 text-xs">
                          <N v={c.date} /> · {c.description ?? "—"} · <N v={c.amount} />
                          <ActionButton t={t.p5} path={`/workspaces/${ws}/receipts/${r.id}/attach`} body={{ transactionId: c.id }} label={R.attach} testId="rcpt-attach" />
                        </div>
                      ))}
                      <ActionButton t={t.p5} path={`/workspaces/${ws}/receipts/${r.id}/no-match`} body={{}} label={R.noMatch} testId="rcpt-no-match" />
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {r.draft?.status === "draft" && <Link href={`/app/w/${ws}/transactions`} className="btn-secondary text-xs" data-testid="rcpt-review">{R.review}</Link>}
                    {r.status !== "matched" && r.draft?.status !== "posted" && <ActionButton t={t.p5} path={`/workspaces/${ws}/receipts/${r.id}`} method="DELETE" label={R.dismiss} testId="rcpt-dismiss" />}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
