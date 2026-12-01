import { PageHeader, UnavailableNotice } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { getPageWorkspace } from "../access";

export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  await getPageWorkspace((await params).workspaceId);
  const { t } = await getI18n();
  return (
    <>
      <PageHeader title={t.nav.transactions} />
      <UnavailableNotice t={t} checkpoint="B" />
    </>
  );
}
