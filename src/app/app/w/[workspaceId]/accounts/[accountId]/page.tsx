import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton, JsonForm } from "@/components/capture/BizFinanceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { addDays, todayIn } from "@/lib/capture/parse";
import { getI18n } from "@/lib/i18n/server";
import { accountBalances, balanceHistory, listReconciliations } from "@/server/services/accounts";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { getPageWorkspace } from "../../access";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function Tile({ label, value, id }: { label: string; value: string; id: string }) {
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-lg font-semibold"><span className="tabular" dir="ltr" data-testid={id}>{value}</span></div>
    </div>
  );
}

/** One money account (M05): cleared/pending/projected, balance history, reconciliation, details. */
export default async function AccountPage({ params, searchParams }: { params: Promise<{ workspaceId: string; accountId: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { workspaceId, accountId } = await params;
  const { ctx } = await getPageWorkspace(workspaceId);
  const [{ t }, sp] = await Promise.all([getI18n(), searchParams]);
  const A = t.p5.accounts;
  const acc = (await listAccounts(ctx)).find((a) => a.id === accountId);
  if (!acc || acc.kind === "debit_card" || !ctx.permissions.has("reports:read")) notFound();
  const { timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const from = sp.from && DATE.test(sp.from) ? sp.from : addDays(today, -89);
  const to = sp.to && DATE.test(sp.to) && sp.to >= from ? sp.to : today;
  const [b, h, recs] = await Promise.all([accountBalances(ctx, accountId), balanceHistory(ctx, accountId, from, to), listReconciliations(ctx, accountId)]);
  const ws = ctx.tenantId;
  const canPost = ctx.permissions.has("transactions:post");
  return (
    <div className="space-y-6" data-testid="account-detail">
      <PageHeader title={acc.name} subtitle={`${A.kinds[acc.kind as keyof typeof A.kinds] ?? acc.kind} · ${acc.currency}${acc.maskedIdentifier ? ` · •••• ${acc.maskedIdentifier}` : ""}`} />
      <Link href={`/app/w/${ws}/accounts`} className="text-sm underline">{A.back}</Link>

      <section className="card space-y-3 p-5" aria-label={A.cleared}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Tile label={A.cleared} value={b.cleared} id="acc-cleared" />
          <Tile label={A.pendingBal} value={b.pending} id="acc-pending" />
          <Tile label={A.drafts} value={b.drafts} id="acc-drafts" />
          <Tile label={A.projected} value={b.projected} id="acc-projected" />
        </div>
        <p className="text-xs text-muted">{A.balancesNote}</p>
      </section>

      <section className="card space-y-3 p-5" aria-labelledby="hist-h">
        <h2 id="hist-h" className="text-base font-semibold">{A.history}</h2>
        <form method="get" className="flex flex-wrap items-end gap-2 text-sm">
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{A.from}</span><input name="from" type="date" dir="ltr" defaultValue={from} className="field-input" /></label>
          <label className="flex flex-col gap-1"><span className="text-xs text-muted">{A.to}</span><input name="to" type="date" dir="ltr" defaultValue={to} className="field-input" /></label>
          <button className="btn-secondary" type="submit">{A.show}</button>
        </form>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="acc-history">
            <thead className="text-xs text-muted"><tr><th className="py-1 text-start font-medium">{A.date}</th><th className="text-start font-medium">{A.desc}</th><th className="text-end font-medium">{A.change}</th><th className="text-end font-medium">{A.runningBalance}</th><th /></tr></thead>
            <tbody className="divide-y divide-border">
              <tr className="text-muted"><td className="py-1.5" colSpan={3}>{A.openingRow}</td><td className="text-end"><span className="tabular" dir="ltr" data-testid="acc-opening">{h.opening}</span></td><td /></tr>
              {h.items.map((r, i) => (
                <tr key={`${r.transactionId}-${i}`} data-testid="acc-history-row">
                  <td className="py-1.5"><span className="tabular" dir="ltr">{r.date}</span></td>
                  <td>
                    {r.description ?? ""}
                    {r.pending && <span className="chip ms-1 bg-accent/15 text-xs" data-testid="acc-pending-tag">{A.pendingTag}</span>}
                    {r.status === "reconciled" && <span className="chip ms-1 bg-surface-2 text-xs" data-testid="acc-reconciled-tag">{A.reconciledTag}</span>}
                    {r.reversal && <span className="chip ms-1 bg-surface-2 text-xs">{A.reversalTag}</span>}
                  </td>
                  <td className="text-end"><span className={`tabular ${r.change.startsWith("-") ? "text-danger" : ""}`} dir="ltr">{r.change}</span></td>
                  <td className="text-end"><span className="tabular" dir="ltr">{r.balance}</span></td>
                  <td className="text-end">
                    {canPost && r.status === "posted" && !r.reversal && r.kind !== "opening_balance" && r.kind !== "adjustment" && (
                      <ActionButton t={t.p5} path={`/workspaces/${ws}/transactions/${r.transactionId}/pending`} body={{ pending: !r.pending }} label={r.pending ? A.markCleared : A.markPending} testId={r.pending ? "acc-clear" : "acc-mark-pending"} />
                    )}
                  </td>
                </tr>
              ))}
              <tr className="font-semibold"><td className="py-1.5" colSpan={3}>{A.closingRow}</td><td className="text-end"><span className="tabular" dir="ltr" data-testid="acc-closing">{h.closing}</span></td><td /></tr>
            </tbody>
          </table>
        </div>
      </section>

      {canPost && (
        <section className="card space-y-3 p-5" aria-labelledby="rec-h">
          <h2 id="rec-h" className="text-base font-semibold">{A.reconcile}</h2>
          <p className="text-xs text-muted">{A.reconHint}</p>
          <JsonForm t={t.p5} path={`/workspaces/${ws}/accounts/${accountId}/reconciliations`} testId="rec-form" submit={A.run}
            fields={[
              { name: "statementDate", label: A.statementDate, type: "date", required: true, initial: today },
              { name: "statementBalance", label: `${A.statementBalance} (${acc.currency})`, type: "amount", required: true },
              { name: "adjust", label: A.adjust, type: "bool" },
            ]} />
          <h3 className="pt-2 text-sm font-semibold">{A.reconList}</h3>
          {recs.length === 0 ? <p className="text-sm text-muted">{A.noRecon}</p> : (
            <ul className="divide-y divide-border text-sm">
              {recs.map((r) => (
                <li key={r.id} className="flex flex-wrap justify-between gap-2 py-2" data-testid="rec-row">
                  <span><span className="tabular" dir="ltr">{r.statementDate}</span> · {r.status === "closed" ? <span className="text-success" data-testid="rec-closed">{A.closed}</span> : <span className="text-danger" data-testid="rec-open">{A.openRecon}</span>}</span>
                  <span className="text-xs">{A.statementBalance}: <span className="tabular" dir="ltr">{r.statementBalance}</span> · {A.recorded}: <span className="tabular" dir="ltr">{r.recorded}</span> · {A.difference}: <span className="tabular font-semibold" dir="ltr" data-testid="rec-diff">{r.difference}</span></span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {ctx.permissions.has("accounts:write") && (
        <section className="card space-y-3 p-5" aria-labelledby="edit-h">
          <h2 id="edit-h" className="text-base font-semibold">{A.edit}</h2>
          <JsonForm t={t.p5} path={`/workspaces/${ws}/accounts/${accountId}`} method="PATCH" testId="acc-edit" submit={A.save}
            fields={[
              { name: "name", label: A.name, initial: acc.name, required: true },
              { name: "institutionName", label: A.institution, initial: acc.institutionName ?? "", nullable: true },
              { name: "maskedIdentifier", label: A.lastFour, initial: acc.maskedIdentifier ?? "", nullable: true },
              { name: "groupLabel", label: A.group, initial: acc.groupLabel ?? "", nullable: true },
            ]} />
        </section>
      )}
    </div>
  );
}
