/**
 * Optional sub-path the whole app is served under (e.g. "/thraa" for a test
 * deployment at https://example.com/thraa). Empty for local development.
 * Build-time value: Next.js inlines NEXT_PUBLIC_* into client bundles.
 */
export const BASE_PATH = normalize(process.env.NEXT_PUBLIC_BASE_PATH);

function normalize(v: string | undefined): string {
  const s = (v ?? "").trim().replace(/\/+$/, "");
  if (!s) return "";
  return s.startsWith("/") ? s : `/${s}`;
}

/** Prefix an app-absolute path ("/app") with the base path. Next <Link>/redirect() already do this. */
export function withBasePath(path: string): string {
  return `${BASE_PATH}${path}`;
}
