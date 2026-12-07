import { z } from "zod";
import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { calendarIcs } from "@/server/services/calendar";

const q = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  privacy: z.enum(["private", "detailed"]).default("private"),
  consent: z.enum(["1", "true"]).optional(),
});

/** M13-F08: GET ICS of planned dates; requires consent=1; private titles by default. */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const i = parseQuery(request, q);
  const r = await calendarIcs(ctx, { from: i.from, to: i.to, privacy: i.privacy, consent: !!i.consent });
  return new Response(r.body, {
    status: 200,
    headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": `attachment; filename="tharaa-${i.from}-${i.to}.ics"`, "cache-control": "no-store", "x-request-id": meta.requestId },
  });
});
