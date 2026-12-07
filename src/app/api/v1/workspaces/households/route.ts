import { apiRoute, json, readJson } from "@/server/api/handler";
import { createHouseholdWorkspace } from "@/server/services/workspaces";
import { createHouseholdSchema } from "@/server/validation/workspace";

/** M24-F07: create a family space; the creator is its owner. */
export const POST = apiRoute(async ({ request, session, meta }) => {
  const input = await readJson(request, createHouseholdSchema);
  const ws = await createHouseholdWorkspace({ userId: session.user.id, displayName: session.user.name, request: meta }, input);
  return json({ data: ws }, 201, meta.requestId);
});
