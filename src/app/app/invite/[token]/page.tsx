import { AcceptInvite } from "@/components/capture/MembersUI";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";
import { previewInvitation } from "@/server/services/members";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const session = await requirePageSession();
  const { token } = await params;
  const { t } = await getI18n();
  const a = t.ops.members.accept;
  const p = await previewInvitation(token, session.user);
  return (
    <div className="space-y-6">
      <PageHeader title={a.title} />
      {!p.valid ? (
        <p className="card p-4 text-sm" data-testid="invite-invalid">{a.invalid}</p>
      ) : !p.emailMatches ? (
        <p className="card p-4 text-sm" data-testid="invite-wrong-email">{a.wrongEmail}</p>
      ) : (
        <AcceptInvite ops={t.ops} token={token} workspaceName={p.workspaceName} role={p.role} failed={t.p5.drafts.failed} />
      )}
    </div>
  );
}
