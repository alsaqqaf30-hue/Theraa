import { AssetCard, AssetForm, type ClientAsset } from "@/components/capture/AssetsUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { todayIn } from "@/lib/capture/parse";
import { getI18n } from "@/lib/i18n/server";
import { investmentAccounts, listAssets, netWorth, type AssetView } from "@/server/services/assets";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { listLoans } from "@/server/services/loans";
import { getPageWorkspace } from "../access";

const clientAsset = (a: AssetView): ClientAsset => ({
  id: a.id, kind: a.kind, name: a.name, symbol: a.symbol, currency: a.currency, units: a.units, weightGrams: a.weightGrams, purity: a.purity, ownershipPercent: a.ownershipPercent,
  closed: a.closed, cost: a.cost, value: a.value, valueBasis: a.valueBasis, valuedOn: a.valuedOn, unitPrice: a.unitPrice, companyValue: a.companyValue, stale: a.stale,
  unrealized: a.unrealized, realized: a.realized, dividends: a.dividends, fees: a.fees, totalReturn: a.totalReturn, returnPercent: a.returnPercent, linkedDebt: a.linkedDebt,
  netEquity: a.netEquity, investmentAccountId: a.investmentAccountId, valuations: a.valuations,
});

export default async function AssetsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { t } = await getI18n();
  const A = t.p5.assets;
  if (!ctx.permissions.has("reports:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={A.title} />
        <p className="card p-4 text-sm">{A.noPermission}</p>
      </div>
    );
  }
  const settings = await workspaceMoneySettings(ctx);
  const today = todayIn(settings.timezone);
  const canPost = ctx.permissions.has("transactions:post");
  const canCreate = canPost && ctx.permissions.has("accounts:write");
  const [list, nw, accounts, brokers, loans] = await Promise.all([
    listAssets(ctx),
    netWorth(ctx),
    ctx.permissions.has("accounts:read") ? listAccounts(ctx) : Promise.resolve([]),
    investmentAccounts(ctx),
    listLoans(ctx),
  ]);
  const accs = accounts.filter((a) => !a.isLiability && a.currency === settings.base).map((a) => ({ id: a.id, name: a.name }));
  const borrowed = loans.filter((l) => l.direction === "borrowed" && l.state === "active").map((l) => ({ id: l.id, name: `${l.counterparty} (${l.outstanding})` }));
  const rows: [string, string, string][] = [
    [A.cash, nw.cash, "nw-cash"],
    [A.investmentCash, nw.investmentCash, "nw-invcash"],
    [A.investments, nw.investments, "nw-investments"],
    [A.otherAssets, nw.otherAssets, "nw-other"],
    [A.receivables, nw.receivables, "nw-receivables"],
  ];
  return (
    <div className="space-y-6" data-testid="assets-page">
      <PageHeader title={A.title} subtitle={A.subtitle} />
      <section className="card grid gap-2 p-4 text-sm sm:grid-cols-3" data-testid="net-worth">
        <h2 className="font-semibold sm:col-span-3">{A.netWorth}: <span data-testid="nw-total">{nw.netWorth}</span> {nw.currency}{nw.reconciles && <span className="ms-2 text-xs text-muted">✓ {A.reconciles}</span>}</h2>
        {rows.map(([label, v, id]) => <p key={id}>{label}: <span data-testid={id}>{v}</span></p>)}
        <p className="text-danger">{A.liabilities}: <span data-testid="nw-liabilities">{nw.liabilities}</span></p>
        <p className="text-xs text-muted sm:col-span-3">{nw.note}</p>
      </section>
      <p className="text-xs text-muted">{A.method} {A.noFeed}</p>
      {list.length === 0 ? <p className="card p-4 text-sm text-muted" data-testid="assets-empty">{A.empty}</p> : (
        <ul className="grid gap-3 lg:grid-cols-2" data-testid="assets-list">
          {list.map((a) => <AssetCard key={a.id} t={t.p5} workspaceId={ctx.tenantId} asset={clientAsset(a)} accounts={accs} canPost={canPost} today={today} />)}
        </ul>
      )}
      {canCreate && <AssetForm t={t.p5} workspaceId={ctx.tenantId} baseCurrency={settings.base} accounts={accs} brokers={brokers} loans={borrowed} today={today} />}
    </div>
  );
}
