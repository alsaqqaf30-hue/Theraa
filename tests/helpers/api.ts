import { TEST_BASE_URL } from "./test-config";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- route handlers have per-route param types
type Handler = (req: Request, ctx: { params: Promise<any> }) => Promise<Response>;

export interface CallOptions {
  method?: string;
  cookie?: string;
  body?: unknown;
  params?: Record<string, string>;
  origin?: string | null;
  query?: string;
}

/** Invokes a Next.js route handler exactly as the framework would, without a server. */
export async function callRoute(handler: Handler, path: string, opts: CallOptions = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const origin = opts.origin === undefined ? TEST_BASE_URL : opts.origin;
  if (origin) headers.origin = origin;
  const req = new Request(`${TEST_BASE_URL}${path}${opts.query ?? ""}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}
