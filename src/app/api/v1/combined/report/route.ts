import { apiRoute, parseQuery } from "@/server/api/handler";
import { consolidate } from "@/server/services/group";
import { groupReportQuerySchema } from "@/server/validation/capture";

/** GET ?scope=all|businesses&from&to&asOf&view=full|ownership — management report across the caller's workspaces. */
export const GET = apiRoute(async ({ request, session }) => consolidate(session.user.id, parseQuery(request, groupReportQuerySchema)));
