import { apiRoute } from "@/server/api/handler";
import { acceptInvitation, previewInvitation } from "@/server/services/members";

export const GET = apiRoute<{ token: string }>(async ({ session, params }) => previewInvitation(params.token, session.user));

/** Accept: signed-in, verified user whose email matches the invitation. */
export const POST = apiRoute<{ token: string }>(async ({ session, params, meta }) => acceptInvitation(session.user, params.token, meta));
