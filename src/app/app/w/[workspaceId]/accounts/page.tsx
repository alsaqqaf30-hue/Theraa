import Link from "next/link";
import { AccountForm } from "@/components/capture/AccountForm";
import { ActionButton, JsonForm } from "@/components/capture/BizFinanceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { CURRENCY_CODES, Money, isCurrencyCode } from "@/lib/money";
import { listArchivedAccounts } from "@/server/services/accounts";
import { personalWorkspaceId } from "@/server/services/household";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { getPageWorkspace } from "../access";

export default async function AccountsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ locale, t }, accounts, archived, { base }] = await Promise.all([getI18n(), listAccounts(ctx), listArchivedAccounts(ctx), workspaceMoneySettings(ctx)]);
  const p5 = t.p5;
  const A = p5.accounts;
  const ws = ctx.tenantId;
  const canWrite = ctx.permissions.has("accounts:write");
  const household = ctx.kind === "household" ? { t: p5.household, personalId: await personalWorkspaceId(ctx.userId) } : undefined;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const banks = accounts.filter((a) => a.kind === "bank_current" || a.kind === "bank_savings");
  // F11: grouped by label (institution groups), in display order inside each group.
  const groups = [...new Set(accounts.map((a) => a.groupLabel ?? ""))];
  return (
    <div className="space-y-6" data-testid="accounts-page">
      <PageHeader title={A.title} subtitle={A.subtitle} />
      {accounts.length === 0 ? (
        <p className="card p-5 text-sm text-muted" data-testid="accounts-empty">{A.empty}</p>
      ) : (
        groups.map((g) => (
          <section key={g || "-"} className="space-y-3" aria-label={g || A.ungrouped}>
            {groups.length > 1 && <h2 className="text-sm font-semibold text-muted" data-testid="account-group">{g || A.ungrouped}</h2>}
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="account-list">
              {accounts.filter((a) => (a.groupLabel ?? "") === g).map((a) => (
                <li key={a.id} className="card flex flex-col p-5" data-testid="account-card">
                  <p className="text-xs text-muted">
                    {A.kinds[a.kind as keyof typeof A.kinds] ?? a.kind}
                    {a.institutionName ? ` · ${a.institutionName}` : ""}
                    {a.maskedIdentifier && <span dir="ltr" data-testid="account-last4"> · •••• {a.maskedIdentifier}</span>}
                  </p>
                  <h3 className="mt-1 text-base font-semibold" data-testid="account-name-label">{a.name}</h3>
                  {a.kind === "debit_card" && a.linkedAccountId && <p className="mt-2 text-xs text-muted" data-testid="account-linked">{A.linkedTo} {byId.get(a.linkedAccountId)?.name}</p>}
                  {a.balanceMinor !== null && (
                    <>
                      <p className="mt-3 text-xs text-muted">{a.isLiability ? A.owed : A.balance}</p>
                      <p className={`tabular text-xl font-bold ${a.balanceMinor < 0n ? "text-danger" : ""}`} data-testid="account-balance">
                        {isCurrencyCode(a.currency) ? Money.ofMinor(a.balanceMinor, a.currency).format(locale) : a.balanceMinor.toString()}
                      </p>
                    </>
                  )}
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-3 text-xs">
                    {a.kind !== "debit_card" && ctx.permissions.has("reports:read") && <Link className="underline" href={`/app/w/${ws}/accounts/${a.id}`} data-testid="account-open">{A.open}</Link>}
                    {canWrite && (
                      <>
                        <ActionButton t={p5} path={`/workspaces/${ws}/accounts/${a.id}/move`} body={{ direction: "up" }} label={A.up} testId="account-up" />
                        <ActionButton t={p5} path={`/workspaces/${ws}/accounts/${a.id}/move`} body={{ direction: "down" }} label={A.down} testId="account-down" />
                        <ActionButton t={p5} path={`/workspaces/${ws}/accounts/${a.id}`} method="PATCH" body={{ archived: true }} label={A.archive} testId="account-archive" />
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {canWrite && <AccountForm t={p5} workspaceId={ws} baseCurrency={base} currencies={[base, ...CURRENCY_CODES.filter((c) => c !== base)]} household={household} />}
      {canWrite && banks.length > 0 && (
        <section className="card space-y-3 p-5" aria-labelledby="dc-h">
          <h2 id="dc-h" className="text-base font-semibold">{A.debitCard}</h2>
          <p className="text-xs text-muted">{A.debitCardHint}</p>
          <JsonForm t={p5} path={`/workspaces/${ws}/accounts/debit-cards`} testId="dc-form" submit={A.addCard}
            fields={[
              { name: "name", label: A.cardName, required: true },
              { name: "linkedAccountId", label: A.bankAccount, type: "select", options: banks.map((b) => ({ value: b.id, label: b.name })) },
              { name: "maskedIdentifier", label: A.lastFour },
            ]} />
        </section>
      )}
      {archived.length > 0 && (
        <section className="card space-y-2 p-5" aria-labelledby="arch-h">
          <h2 id="arch-h" className="text-base font-semibold">{A.archived}</h2>
          <p className="text-xs text-muted">{A.archivedHint}</p>
          <ul className="divide-y divide-border text-sm">
            {archived.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2 py-2" data-testid="account-archived">
                <span>{a.name} <span className="text-xs text-muted">· {A.kinds[a.kind as keyof typeof A.kinds] ?? a.kind} · {a.currency}</span></span>
                {canWrite && <ActionButton t={p5} path={`/workspaces/${ws}/accounts/${a.id}`} method="PATCH" body={{ archived: false }} label={A.restore} testId="account-restore" />}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
