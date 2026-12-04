import { z } from "zod";
import { apiRoute, parseQuery } from "@/server/api/handler";
import { getCombinedView } from "@/server/services/combined";

const query = z.object({ scope: z.enum(["all", "businesses"]).default("all") });

export const GET = apiRoute(async ({ request, session }) => {
  const { scope } = parseQuery(request, query);
  return getCombinedView(session.user.id, scope);
});
