import { apiRoute } from "@/server/api/handler";
import { integrationHealth } from "@/server/services/support";

/** M25-F24: integration health for the signed-in user (states and error codes only). */
export const GET = apiRoute(async ({ session }) => ({ integrations: await integrationHealth(session.user.id) }));
