import { apiRoute, readJson } from "@/server/api/handler";
import { getGroupSettings, setReportingCurrency } from "@/server/services/group";
import { groupCurrencySchema } from "@/server/validation/capture";

export const GET = apiRoute(async ({ session }) => getGroupSettings(session.user.id));
export const PUT = apiRoute(async ({ request, session }) => setReportingCurrency(session.user.id, (await readJson(request, groupCurrencySchema)).reportingCurrency));
