import { InviteForm, MemberControls, RevokeInvite } from "@/components/capture/MembersUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { fmt } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { activity, GRANTABLE_PERMISSIONS, listInvitations, listMembers } from "@/server/services/members";
import { getPageWorkspace } from "../access";

export default async function MembersPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { locale, t } = await getI18n();
  const m = t.ops.members;
  if (ctx.kind === "personal") {
    return (
      <div className="space-y-6">
        <PageHeader title={m.title} />
        <p className="card p-4 text-sm" data-testid="members-personal">{m.personalOnly}</p>
      </div>
    );
  }
  if (!ctx.permissions.has("members:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={m.title} />
        <p className="card p-4 text-sm" data-testid="no-access">{t.ops.noAccess}</p>
      </div>
    );
  }
  const manage = ctx.permissions.has("members:manage");
  const [members, invites, log] = await Promise.all([
    listMembers(ctx),
    manage ? listInvitations(ctx) : Promise.resolve([]),
    ctx.permissions.has("audit:read") ? activity(ctx, 40) : Promise.resolve(null),
  ]);
  const when = (iso: string) => new Intl.DateTimeFormat(locale === "ar" ? "ar-AE" : "en-AE", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Dubai" }).format(new Date(iso));

  return (
    <div className="space-y-6" data-testid="members-page">
      <PageHeader title={m.title} />
      {ctx.kind === "household" && <p className="card p-4 text-sm" data-testid="household-roles">{t.p5.household.rolesHint}</p>}
      <section className="space-y-3" aria-labelledby="mem-h">
        <h2 id="mem-h" className="text-lg font-semibold">{m.current}</h2>
        <ul className="card divide-y divide-border" data-testid="member-list">
          {members.map((x) => (
            <li key={x.membershipId} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 text-sm" data-testid="member-row" data-role={x.role}>
              <span className="min-w-0 flex-1">
                <span className="font-medium">{x.name}{x.isYou ? ` (${m.you})` : ""}</span>
                <span className="block text-xs text-muted" dir="ltr">{x.email}</span>
              </span>
              <span className="chip bg-surface-2 text-muted">{m.roles[x.role]}</span>
              {manage && !x.isYou && x.role !== "owner" && (
                <MemberControls ops={t.ops} workspaceId={ctx.tenantId} failed={t.p5.drafts.failed} member={{ membershipId: x.membershipId, role: x.role as "admin", grants: x.grants }} grantable={GRANTABLE_PERMISSIONS as unknown as string[]} permissionLabels={t.ops.perms} />
              )}
            </li>
          ))}
        </ul>
      </section>

      {manage && (
        <>
          <InviteForm ops={t.ops} workspaceId={ctx.tenantId} failed={t.p5.drafts.failed} />
          {invites.length > 0 && (
            <section className="space-y-3" aria-labelledby="inv-h">
              <h2 id="inv-h" className="text-lg font-semibold">{m.pending}</h2>
              <ul className="card divide-y divide-border" data-testid="invite-list">
                {invites.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-3 p-4 text-sm" data-testid="invite-row">
                    <span className="flex-1" dir="ltr">{i.email}</span>
                    <span className="chip bg-surface-2 text-muted">{m.roles[i.role as keyof typeof m.roles]}</span>
                    <span className="text-xs text-muted">{fmt(m.expires, { date: when(i.expiresAt) })}</span>
                    <RevokeInvite ops={t.ops} workspaceId={ctx.tenantId} id={i.id} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {log && (
        <section className="space-y-3" aria-labelledby="act-h">
          <h2 id="act-h" className="text-lg font-semibold">{m.activity}</h2>
          {log.length === 0 ? (
            <p className="card p-4 text-sm text-muted">{m.activityEmpty}</p>
          ) : (
            <ul className="card divide-y divide-border text-sm" data-testid="activity-list">
              {log.map((e) => (
                <li key={e.id} className="flex flex-wrap gap-x-4 gap-y-1 p-3" data-testid="activity-row">
                  <span className="tabular w-40 text-xs text-muted">{when(e.occurredAt)}</span>
                  <span className="font-medium">{e.actorName ?? "—"}</span>
                  <code className="text-xs text-muted" dir="ltr">{e.action}</code>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
