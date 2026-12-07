import { z } from "zod";
import { apiRoute, readJson } from "@/server/api/handler";
import { requireRecentSignIn, STEP_UP_SECONDS } from "@/server/auth/session";
import { buildAccountExport, exportableWorkspaces } from "@/server/services/account-data";

const exportSchema = z.object({
  workspaceIds: z.array(z.string().uuid()).max(50).optional(),
  includeSettings: z.boolean().optional(),
});

/** M25-F12: which workspaces can be exported, and whether the sign-in is recent enough (M25-F03 step-up). */
export const GET = apiRoute(async ({ session }) => {
  const age = (Date.now() - session.createdAt.getTime()) / 1000;
  return {
    workspaces: await exportableWorkspaces(session.user.id),
    stepUp: { recent: age <= STEP_UP_SECONDS, signedInAt: session.createdAt.toISOString(), maxAgeSeconds: STEP_UP_SECONDS, twoFactor: session.twoFactorEnabled },
  };
});

/** M25-F12: download the selected workspaces as one JSON file. Needs a sign-in from the last 15 minutes. */
export const POST = apiRoute(async ({ request, session, meta }) => {
  requireRecentSignIn(session);
  const body = await readJson(request, exportSchema);
  const data = await buildAccountExport(session.user.id, body, meta);
  const day = data.exportedAt.slice(0, 10);
  return new Response(JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="tharaa-export-${day}.json"`,
      "cache-control": "no-store",
      "x-request-id": meta.requestId,
    },
  });
});
