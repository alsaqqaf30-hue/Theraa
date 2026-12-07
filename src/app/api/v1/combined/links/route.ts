import { apiRoute, json, readJson } from "@/server/api/handler";
import { createLink, listLinks } from "@/server/services/group";
import { groupLinkSchema } from "@/server/validation/capture";

export const GET = apiRoute(async ({ session }) => listLinks(session.user.id));
export const POST = apiRoute(async ({ request, session, meta }) => json({ data: { id: await createLink(session.user.id, await readJson(request, groupLinkSchema)) } }, 201, meta.requestId));
