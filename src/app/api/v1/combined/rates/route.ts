import { apiRoute, json, readJson } from "@/server/api/handler";
import { addRate } from "@/server/services/group";
import { groupRateSchema } from "@/server/validation/capture";

/** POST { from, to, rate (units of `to` per 1 `from`), asOf, source } */
export const POST = apiRoute(async ({ request, session, meta }) => json({ data: await addRate(session.user.id, await readJson(request, groupRateSchema)) }, 201, meta.requestId));
