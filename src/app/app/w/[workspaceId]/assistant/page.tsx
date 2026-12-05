import { AssistantChat } from "@/components/capture/AssistantChat";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { getPageWorkspace } from "../access";
import { captureOptionsView } from "../capture-options";

export default async function AssistantPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const { locale, t } = await getI18n();
  return (
    <div className="max-w-3xl space-y-6" data-testid="assistant-page">
      <PageHeader title={t.p5.assistant.title} subtitle={t.p5.assistant.subtitle} />
      <AssistantChat t={t.p5} workspaceId={ctx.tenantId} options={await captureOptionsView(ctx, locale)} locale={locale} />
    </div>
  );
}
