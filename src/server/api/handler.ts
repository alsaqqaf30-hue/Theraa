import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { authenticateRequest, type AuthSession } from "../auth/session";
import { AppError, validationFailed } from "../errors";
import { getEnv } from "../env";
import type { RequestMeta } from "../audit/audit";

export const API_VERSION = "v1";
const MAX_JSON_BYTES = 64 * 1024;
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface ApiContext<P> {
  request: Request;
  params: P;
  session: AuthSession;
  meta: RequestMeta & { requestId: string };
}

function jsonReplacer(_key: string, value: unknown) {
  return typeof value === "bigint" ? value.toString() : value;
}

export function json(body: unknown, status = 200, requestId?: string): Response {
  return new Response(JSON.stringify(body, jsonReplacer), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-api-version": API_VERSION,
      ...(requestId ? { "x-request-id": requestId } : {}),
    },
  });
}

function errorResponse(err: AppError, requestId: string): Response {
  return json(
    { error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) }, requestId },
    err.status,
    requestId,
  );
}

/**
 * Cookie-authenticated state changes must come from our own origin (CSRF
 * defence in addition to SameSite=Lax cookies). Requests without an Origin
 * header are rejected for mutating methods.
 */
function assertSameOrigin(request: Request) {
  if (!MUTATING.has(request.method)) return;
  const expected = new URL(getEnv().BETTER_AUTH_URL).origin;
  const origin = request.headers.get("origin");
  if (origin !== expected) throw new AppError("CSRF_REJECTED", 403, "Cross-origin request rejected");
}

export async function readJson<S extends z.ZodType>(request: Request, schema: S): Promise<z.infer<S>> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new AppError("UNSUPPORTED_MEDIA_TYPE", 415, "Expected application/json");
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_JSON_BYTES) throw new AppError("PAYLOAD_TOO_LARGE", 413, "Request body too large");
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_JSON_BYTES) throw new AppError("PAYLOAD_TOO_LARGE", 413, "Request body too large");
  let raw: unknown;
  try {
    raw = text.length ? JSON.parse(text) : {};
  } catch {
    throw validationFailed([{ path: [], message: "Malformed JSON" }]);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw validationFailed(parsed.error.issues.map((i) => ({ path: i.path, message: i.message, code: i.code })));
  }
  return parsed.data;
}

export function parseQuery<S extends z.ZodType>(request: Request, schema: S): z.infer<S> {
  const params = Object.fromEntries(new URL(request.url).searchParams.entries());
  const parsed = schema.safeParse(params);
  if (!parsed.success) {
    throw validationFailed(parsed.error.issues.map((i) => ({ path: i.path, message: i.message, code: i.code })));
  }
  return parsed.data;
}

/**
 * Wraps a versioned API route: request id, same-origin check, authentication
 * (verified email required), consistent JSON errors, no-store caching.
 */
export function apiRoute<P = Record<string, never>>(
  handler: (ctx: ApiContext<P>) => Promise<Response | unknown>,
) {
  return async (request: Request, routeCtx: { params: Promise<P> }): Promise<Response> => {
    const requestId = randomUUID();
    try {
      assertSameOrigin(request);
      const session = await authenticateRequest(request);
      const params = (await routeCtx?.params) ?? ({} as P);
      const meta = {
        requestId,
        ipAddress: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
        userAgent: request.headers.get("user-agent"),
      };
      const result = await handler({ request, params, session, meta });
      return result instanceof Response ? result : json({ data: result }, 200, requestId);
    } catch (err) {
      if (err instanceof AppError) return errorResponse(err, requestId);
      console.error(`[api] ${request.method} ${new URL(request.url).pathname} failed (request ${requestId})`, err);
      return errorResponse(new AppError("INTERNAL", 500, "Internal server error"), requestId);
    }
  };
}
