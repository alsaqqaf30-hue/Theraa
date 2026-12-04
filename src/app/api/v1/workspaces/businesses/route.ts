import { apiRoute, json, readJson } from "@/server/api/handler";
import { createBusinessWorkspace } from "@/server/services/workspaces";
import { createBusinessSchema } from "@/server/validation/workspace";

export const POST = apiRoute(async ({ request, session, meta }) => {
  const input = await readJson(request, createBusinessSchema);
  const ws = await createBusinessWorkspace(
    { userId: session.user.id, displayName: session.user.name, request: meta },
    input,
  );
  return json({ data: ws }, 201, meta.requestId);
});
