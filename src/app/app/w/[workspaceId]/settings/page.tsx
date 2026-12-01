import { WorkspaceSettingsForm } from "@/components/forms/WorkspaceForms";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { getWorkspaceDetail } from "@/server/services/workspaces";
import { getPageWorkspace } from "../access";

export default async function WorkspaceSettingsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ locale, t }, ws] = await Promise.all([getI18n(), getWorkspaceDetail(ctx)]);
  return (
    <div className="max-w-3xl">
      <PageHeader title={t.workspaceSettings.title} subtitle={ws.displayName} />
      <div className="card p-5 sm:p-8">
        <WorkspaceSettingsForm t={t} locale={locale} workspace={ws} canEdit={ctx.permissions.has("workspace:update")} />
      </div>
    </div>
  );
}
