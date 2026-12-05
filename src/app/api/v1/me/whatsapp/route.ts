import { apiRoute, json, readJson } from "@/server/api/handler";
import { createLinkChallenge, getIdentity, recentChannelLog, unlinkIdentity, updateIdentityPrefs, whatsappMode } from "@/server/services/whatsapp";
import { linkPhoneSchema, whatsappPrefsSchema } from "@/server/validation/capture";

export const GET = apiRoute(async ({ session }) => {
  const identity = await getIdentity(session.user.id);
  return { mode: whatsappMode(), identity, log: await recentChannelLog(identity?.id ?? null) };
});

/** Starts linking: returns a one-time code the user sends FROM WhatsApp to the THARAA number. */
export const POST = apiRoute(async ({ request, session, meta }) => {
  const { phone } = await readJson(request, linkPhoneSchema);
  return json({ data: await createLinkChallenge(session.user.id, phone) }, 201, meta.requestId);
});

export const PATCH = apiRoute(async ({ request, session }) => updateIdentityPrefs(session.user.id, await readJson(request, whatsappPrefsSchema)));

export const DELETE = apiRoute(async ({ session }) => {
  await unlinkIdentity(session.user.id);
  return { unlinked: true };
});
