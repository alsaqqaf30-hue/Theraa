import { ApprovalToggle, DocForm, DocRow, PartyForm, type ClientDoc } from "@/components/capture/BusinessUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { addDays, todayIn } from "@/lib/capture/parse";
import { getI18n } from "@/lib/i18n/server";
import { AGING_BUCKETS, aging, bizCashForecast, clientProfitability, getBusinessSettings, listDocs, listParties, vendorSpend, type DocView } from "@/server/services/business";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { listCategories } from "@/server/services/workspaces";
import { getPageWorkspace } from "../access";

/** Plain, serializable fields only (no bigint) for the client rows. */
const clientDoc = (d: DocView): ClientDoc => ({
  id: d.id, kind: d.kind, number: d.number, partyName: d.partyName, issueDate: d.issueDate, dueDate: d.dueDate, currency: d.currency, status: d.status, state: d.state,
  total: d.total, paid: d.paid, credited: d.credited, writtenOff: d.writtenOff, outstanding: d.outstanding, daysOverdue: d.daysOverdue, expectedDate: d.expectedDate, confidence: d.confidence,
});

export default async function BusinessPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { t, locale } = await getI18n();
  const B = t.p5.business;
  if (ctx.kind !== "business" || !ctx.permissions.has("transactions:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={B.title} />
        <p className="card p-4 text-sm">{ctx.kind !== "business" ? B.onlyBusiness : B.noPermission}</p>
      </div>
    );
  }
  const settings = await workspaceMoneySettings(ctx);
  const today = todayIn(settings.timezone);
  const canPost = ctx.permissions.has("transactions:post");
  const canWrite = ctx.permissions.has("transactions:write");
  const canReports = ctx.permissions.has("reports:read");
  const [clients, suppliers, invoices, bills, approval, accounts, cats] = await Promise.all([
    listParties(ctx, "client"),
    listParties(ctx, "supplier"),
    listDocs(ctx, "invoice"),
    listDocs(ctx, "bill"),
    getBusinessSettings(ctx),
    ctx.permissions.has("accounts:read") ? listAccounts(ctx) : Promise.resolve([]),
    ctx.permissions.has("categories:read") ? listCategories(ctx) : Promise.resolve([]),
  ]);
  const [arAging, apAging, forecast, profit, vendors] = canReports
    ? await Promise.all([aging(ctx, "invoice"), aging(ctx, "bill"), bizCashForecast(ctx), clientProfitability(ctx), vendorSpend(ctx, addDays(today, -365), today)])
    : [null, null, null, null, null];
  const accs = accounts.filter((a) => !a.isLiability && a.currency === settings.base).map((a) => ({ id: a.id, name: a.name }));
  const catsOf = (kind: "income" | "expense") => cats.filter((c) => c.kind === kind && !c.archived).map((c) => ({ id: c.id, name: locale === "en" ? c.nameEn : c.nameAr }));
  const opt = (xs: { id: string; name: string; archivedAt: Date | null }[]) => xs.filter((x) => !x.archivedAt).map((x) => ({ id: x.id, name: x.name }));
  const rowProps = { t: t.p5, workspaceId: ctx.tenantId, accounts: accs, canPost, canWrite, canWriteOff: canPost && ctx.permissions.has("accounts:write"), today };
  const visible = (xs: DocView[]) => xs.filter((d) => d.state !== "void");
  const agingTable = (title: string, a: NonNullable<typeof arAging>, testid: string) => (
    <section className="card overflow-x-auto p-4" data-testid={testid}>
      <h2 className="mb-2 font-semibold">{title} · {B.aging}</h2>
      <table className="w-full text-sm">
        <thead><tr><th className="text-start">{B.party}</th>{AGING_BUCKETS.map((b) => <th key={b} className="text-end">{B.buckets[b]}</th>)}</tr></thead>
        <tbody>
          {a.parties.map((p) => (
            <tr key={p.partyId}><td>{p.partyName}</td>{AGING_BUCKETS.map((b) => <td key={b} className="text-end">{p.buckets[b]}</td>)}</tr>
          ))}
          <tr className="font-semibold"><td>{B.total}</td>{AGING_BUCKETS.map((b) => <td key={b} className="text-end" data-testid={`${testid}-${b}`}>{a.total[b]}</td>)}</tr>
        </tbody>
      </table>
    </section>
  );
  return (
    <div className="space-y-6" data-testid="biz-page">
      <PageHeader title={B.title} subtitle={B.subtitle} />
      <p className="text-xs text-muted">{B.notSentNote}</p>
      {ctx.permissions.has("accounts:write") && <ApprovalToggle t={t.p5} workspaceId={ctx.tenantId} value={approval.billApprovalRequired} />}
      {canWrite && <PartyForm t={t.p5} workspaceId={ctx.tenantId} />}

      <section className="space-y-3" data-testid="biz-invoices">
        <h2 className="text-lg font-semibold">{B.invoices}</h2>
        {visible(invoices).length === 0 ? <p className="card p-4 text-sm text-muted">{B.empty}</p> : (
          <ul className="grid gap-3 lg:grid-cols-2">{visible(invoices).map((d) => <DocRow key={d.id} {...rowProps} doc={clientDoc(d)} />)}</ul>
        )}
        {canWrite && clients.length > 0 && (
          <DocForm key={invoices.length} t={t.p5} workspaceId={ctx.tenantId} kind="invoice" baseCurrency={settings.base} parties={opt(clients)} clients={[]} categories={catsOf("income")} today={today} nextNumber={`INV-${String(invoices.length + 1).padStart(4, "0")}`} />
        )}
      </section>

      <section className="space-y-3" data-testid="biz-bills">
        <h2 className="text-lg font-semibold">{B.bills}</h2>
        {visible(bills).length === 0 ? <p className="card p-4 text-sm text-muted">{B.empty}</p> : (
          <ul className="grid gap-3 lg:grid-cols-2">{visible(bills).map((d) => <DocRow key={d.id} {...rowProps} doc={clientDoc(d)} />)}</ul>
        )}
        {canWrite && suppliers.length > 0 && (
          <DocForm key={bills.length} t={t.p5} workspaceId={ctx.tenantId} kind="bill" baseCurrency={settings.base} parties={opt(suppliers)} clients={opt(clients)} categories={catsOf("expense")} today={today} nextNumber="" />
        )}
      </section>

      {arAging && apAging && agingTable(B.receivables, arAging, "biz-aging-ar")}
      {arAging && apAging && agingTable(B.payables, apAging, "biz-aging-ap")}

      {forecast && forecast.months.length > 0 && (
        <section className="card overflow-x-auto p-4" data-testid="biz-forecast-table">
          <h2 className="mb-2 font-semibold">{B.cashForecast} ({forecast.currency})</h2>
          <table className="w-full text-sm">
            <thead><tr><th className="text-start">-</th><th className="text-end">{B.expectedIn}</th><th className="text-end">{B.expectedOut}</th></tr></thead>
            <tbody>
              {forecast.months.map((m) => (
                <tr key={m.month}>
                  <td>{m.month}</td>
                  <td className="text-end">{m.expectedIn} <span className="text-xs text-muted">({B.confidence.high}: {m.inByConfidence.high})</span></td>
                  <td className="text-end">{m.expectedOut}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {profit && profit.clients.length > 0 && (
        <section className="card overflow-x-auto p-4" data-testid="biz-profit">
          <h2 className="mb-2 font-semibold">{B.profitability}</h2>
          <table className="w-full text-sm">
            <thead><tr><th className="text-start">{B.client}</th><th className="text-end">{B.total}</th><th className="text-end">{B.paid}</th><th className="text-end">{B.costs}</th><th className="text-end">{B.profit}</th></tr></thead>
            <tbody>{profit.clients.map((c) => <tr key={c.clientId}><td>{c.name}</td><td className="text-end">{c.accrued}</td><td className="text-end">{c.collected}</td><td className="text-end">{c.costs}</td><td className="text-end">{c.profit}</td></tr>)}</tbody>
          </table>
        </section>
      )}

      {vendors && vendors.suppliers.length > 0 && (
        <section className="card p-4" data-testid="biz-vendors">
          <h2 className="mb-2 font-semibold">{B.vendorSpend}</h2>
          <ul className="text-sm">{vendors.suppliers.map((s) => <li key={s.supplierId}>{s.name}: {s.total} {vendors.currency} ({s.bills})</li>)}</ul>
        </section>
      )}
    </div>
  );
}
