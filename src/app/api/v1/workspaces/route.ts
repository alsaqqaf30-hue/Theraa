import { apiRoute } from "@/server/api/handler";
import { listWorkspacesForUser } from "@/server/services/workspaces";

/** Lists only the workspaces the caller is an active member of. */
export const GET = apiRoute(async ({ session }) => listWorkspacesForUser(session.user.id));
