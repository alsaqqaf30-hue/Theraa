import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { notFound } from "next/navigation";
import { getI18n } from "@/lib/i18n/server";
import { getEnv } from "@/server/env";

export const dynamic = "force-dynamic";

type Mail = { to: string; subject: string; kind: string; actionUrl?: string; sentAt?: string };

/**
 * Local app only (LOCAL_MAILBOX=true, never in production): the emails THARAA would have sent,
 * so sign-up verification and invitations work on your own computer without an email provider.
 */
export default async function LocalMailPage() {
  const env = getEnv();
  if (!env.LOCAL_MAILBOX) notFound();
  const { t } = await getI18n();
  const dir = path.resolve(env.DEV_OUTBOX_DIR);
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).sort().reverse().slice(0, 30);
  const mails: Mail[] = [];
  for (const f of files) {
    try {
      mails.push(JSON.parse(await readFile(path.join(dir, f), "utf8")));
    } catch {
      // skip unreadable files
    }
  }
  return (
    <div data-testid="local-mail">
      <h1 className="text-2xl font-bold">{t.auth.localMailTitle}</h1>
      <p className="mb-6 mt-2 text-sm text-muted">{t.auth.localMailHint}</p>
      {mails.length === 0 ? (
        <p className="text-sm text-muted">{t.auth.localMailEmpty}</p>
      ) : (
        <ul className="divide-y divide-border text-sm">
          {mails.map((m, i) => (
            <li key={i} className="space-y-1 py-3" data-testid="local-mail-item">
              <div className="font-medium">{m.subject}</div>
              <div className="text-xs text-muted" dir="ltr">{m.to} · {m.sentAt?.slice(0, 16).replace("T", " ")}</div>
              {m.actionUrl && <a className="btn-secondary text-xs" href={m.actionUrl} data-testid="local-mail-open">{t.auth.localMailOpen}</a>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
