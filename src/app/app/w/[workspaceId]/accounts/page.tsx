import { AccountForm } from "@/components/capture/AccountForm";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { CURRENCY_CODES, Money, isCurrencyCode } from "@/lib/money";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { getPageWorkspace } from "../access";

export default async function AccountsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ locale, t }, accounts, { base }] = await Promise.all([getI18n(), listAccounts(ctx), workspaceMoneySettings(ctx)]);
  const p5 = t.p5;
  return (
    <div className="space-y-6" data-testid="accounts-page">
      <PageHeader title={p5.accounts.title} subtitle={p5.accounts.subtitle} />
      {accounts.length === 0 ? (
        <p className="card p-5 text-sm text-muted" data-testid="accounts-empty">{p5.accounts.empty}</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="account-list">
          {accounts.map((a) => (
            <li key={a.id} className="card p-5" data-testid="account-card">
              <p className="text-xs text-muted">{p5.accounts.kinds[a.kind as keyof typeof p5.accounts.kinds] ?? a.kind}{a.institutionName ? ` · ${a.institutionName}` : ""}</p>
              <h3 className="mt-1 text-base font-semibold">{a.name}</h3>
              {a.balanceMinor !== null && (
                <>
                  <p className="mt-3 text-xs text-muted">{a.isLiability ? p5.accounts.owed : p5.accounts.balance}</p>
                  <p className={`tabular text-xl font-bold ${a.balanceMinor < 0n ? "text-danger" : ""}`} data-testid="account-balance">
                    {isCurrencyCode(a.currency) ? Money.ofMinor(a.balanceMinor, a.currency).format(locale) : a.balanceMinor.toString()}
                  </p>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {ctx.permissions.has("accounts:write") && <AccountForm t={p5} workspaceId={ctx.tenantId} baseCurrency={base} currencies={[base, ...CURRENCY_CODES.filter((c) => c !== base)]} />}
    </div>
  );
}
