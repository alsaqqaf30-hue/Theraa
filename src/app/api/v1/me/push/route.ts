import { z } from "zod";
import { apiRoute, readJson } from "@/server/api/handler";
import { pushDeviceCount, pushPublicKey, removePushSubscription, savePushSubscription, sendPush } from "@/server/services/push";

const subscribeSchema = z
  .object({
    action: z.enum(["subscribe", "unsubscribe", "test"]),
    subscription: z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }) }).optional(),
  })
  .strict();

export const GET = apiRoute(async ({ session }) => ({ publicKey: pushPublicKey(), devices: await pushDeviceCount(session.user.id) }));

export const POST = apiRoute(async ({ request, session }) => {
  const body = await readJson(request, subscribeSchema);
  if (body.action === "subscribe" && body.subscription) await savePushSubscription(session.user.id, body.subscription);
  if (body.action === "unsubscribe") await removePushSubscription(session.user.id, body.subscription?.endpoint);
  if (body.action === "test") return sendPush(session.user.id, { title: "ثراء", body: "تم تفعيل الإشعارات على هذا الجهاز.", url: "/app/settings/reminders", tag: "tharaa-test" });
  return { devices: await pushDeviceCount(session.user.id) };
});
