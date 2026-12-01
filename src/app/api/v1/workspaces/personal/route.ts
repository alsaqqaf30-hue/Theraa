import { apiRoute, json, readJson } from "@/server/api/handler";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { createPersonalWorkspaceSchema } from "@/server/validation/workspace";

export const POST = apiRoute(async ({ request, session, meta }) => {
  const input = await readJson(request, createPersonalWorkspaceSchema);
  const ws = await createPersonalWorkspace(
    { userId: session.user.id, displayName: session.user.name, request: meta },
    input,
  );
  return json({ data: ws }, 201, meta.requestId);
});
