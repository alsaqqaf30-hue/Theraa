import Link from "next/link";
import { JsonForm } from "@/components/capture/BizFinanceUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { todayIn } from "@/lib/capture/parse";
import { getI18n } from "@/lib/i18n/server";
import { resolveWorkspaceAccess } from "@/server/authz/workspace-access";
import { householdOverview, personalWorkspaceId } from "@/server/services/household";
import { listAccounts, workspaceMoneySettings } from "@/server/services/ledger";
import { getPageWorkspace } from "../access";

type SP = Record<string, string | undefined>;

/** M24-F07 / M02-F09: the family space overview and contributions. */
export default async function HouseholdPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<SP> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ t, locale }, sp] = await Promise.all([getI18n(), searchParams]);
  const H = t.p5.household;
  if (ctx.kind !== "household") {
    return (
      <div className="space-y-6">
        <PageHeader title={H.title} />
        <p className="card p-4 text-sm">{H.newSubtitle} <Link className="font-semibold underline" href="/app/households/new">{H.newTitle}</Link></p>
      </div>
    );
  }
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const month = sp.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : todayIn(timezone).slice(0, 7);
  const canRead = ctx.permissions.has("reports:read");
  const canPost = ctx.permissions.has("transactions:post");
  const o = canRead ? await householdOverview(ctx, month) : null;
  const personalId = await personalWorkspaceId(ctx.userId);
  const personalCtx = personalId ? await resolveWorkspaceAccess(ctx.userId, personalId) : null;
  const mine = personalCtx ? (await listAccounts(personalCtx)).filter((a) => !a.isLiability && a.currency === base) : [];
  const shared = ctx.permissions.has("accounts:read") ? (await listAccounts(ctx)).filter((a) => !a.isLiability && a.currency === base) : [];
  const roles = t.workspace.roles as Record<string, string>;
  return (
    <div className="max-w-4xl space-y-6" data-testid="household-page">
      <PageHeader title={H.title} subtitle={H.subtitle} />
      <section className="card space-y-1 p-4 text-sm">
        <h2 className="font-semibold">{H.privacyTitle}</h2>
        <p className="text-muted">{H.privacyHint}</p>
      </section>
      {o && (
        <section className="card space-y-3 p-4" data-testid="household-overview">
          <form className="flex items-end gap-2 text-sm">
            <label className="flex flex-col gap-1"><span className="text-xs text-muted">{H.month}</span>
              <input type="month" name="month" defaultValue={month} className="field-input" dir="ltr" />
            </label>
            <button className="btn-secondary" type="submit">↻</button>
          </form>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-border p-3"><div className="text-xs text-muted">{H.spent}</div><div className="text-lg font-semibold tabular" dir="ltr" data-testid="hh-spent">{o.spent} {o.currency}</div></div>
            <div className="rounded-xl border border-border p-3"><div className="text-xs text-muted">{H.contributed}</div><div className="text-lg font-semibold tabular" dir="ltr" data-testid="hh-contributed">{o.contributed} {o.currency}</div></div>
          </div>
          <table className="w-full text-sm">
            <thead><tr className="text-start text-xs text-muted"><th className="text-start">{H.member}</th><th className="text-start">{H.paid}</th><th className="text-start">{H.put}</th></tr></thead>
            <tbody>
              {o.members.map((m) => (
                <tr key={m.userId} className="border-t border-border" data-testid="hh-member">
                  <td className="py-2">{m.name} <span className="text-xs text-muted">· {roles[m.role] ?? m.role}</span></td>
                  <td><span className="tabular" dir="ltr">{m.paid}</span></td>
                  <td><span className="tabular" dir="ltr">{m.contributed}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3 className="text-sm font-semibold">{H.byCategory}</h3>
          {o.categories.length === 0 ? (
            <p className="text-sm text-muted">{H.none}</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {o.categories.map((c) => (
                <li key={c.categoryId} className="flex justify-between py-1.5" data-testid="hh-category"><span>{locale === "ar" ? c.nameAr : c.nameEn}</span><span className="tabular" dir="ltr">{c.amount}</span></li>
              ))}
            </ul>
          )}
        </section>
      )}
      {canPost && (
        <section className="card space-y-2 p-4" data-testid="household-contribute">
          <h2 className="font-semibold">{H.contributeTitle}</h2>
          <p className="text-xs text-muted">{H.contributeHint}</p>
          {!personalId ? (
            <p className="text-sm">{H.needPersonal}</p>
          ) : mine.length === 0 || shared.length === 0 ? (
            <p className="text-sm">{H.noAccounts}</p>
          ) : (
            <JsonForm
              t={t.p5}
              path={`/workspaces/${ctx.tenantId}/household/contributions`}
              testId="hh-contrib"
              submit={H.contribute}
              fields={[
                { name: "fromAccountId", label: H.from, type: "select", options: mine.map((a) => ({ value: a.id, label: a.name })) },
                { name: "toAccountId", label: H.to, type: "select", options: shared.map((a) => ({ value: a.id, label: a.name })) },
                { name: "amount", label: `${H.amount} (${base})`, type: "amount", required: true },
                { name: "date", label: H.date, type: "date", initial: todayIn(timezone), required: true },
              ]}
            />
          )}
        </section>
      )}
    </div>
  );
}
