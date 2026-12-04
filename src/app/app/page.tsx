import { redirect } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { listWorkspacesForUser } from "@/server/services/workspaces";

/** Lands the user in their personal workspace, else their first business, else onboarding. */
export default async function AppIndex() {
  const session = await requirePageSession();
  const workspaces = await listWorkspacesForUser(session.user.id);
  const target = workspaces.find((w) => w.kind === "personal") ?? workspaces[0];
  redirect(target ? `/app/w/${target.id}` : "/app/onboarding");
}
