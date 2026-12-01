import { getPageWorkspace } from "./access";

export default async function WorkspaceLayout({ children, params }: { children: React.ReactNode; params: Promise<{ workspaceId: string }> }) {
  await getPageWorkspace((await params).workspaceId);
  return <>{children}</>;
}
