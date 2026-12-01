import { json } from "@/server/api/handler";

/** Unauthenticated liveness probe. Reveals nothing about data or configuration. */
export function GET() {
  return json({ status: "ok", api: "v1" });
}
