import { handleCallStatus } from "@/server/services/calls";
import { rejected, twilioRequest } from "../_shared";

export async function POST(request: Request) {
  const { ok, sessionId, params } = await twilioRequest(request, "status");
  if (!ok) return rejected();
  await handleCallStatus(sessionId, params.CallStatus, params.AnsweredBy);
  return new Response(null, { status: 204 });
}
