import { apiRoute } from "@/server/api/handler";
import { getProfile } from "@/server/services/profile";
import { listWorkspacesForUser } from "@/server/services/workspaces";

export const GET = apiRoute(async ({ session }) => {
  const [profile, workspaces] = await Promise.all([
    getProfile(session.user.id),
    listWorkspacesForUser(session.user.id),
  ]);
  return { user: profile, workspaces };
});
