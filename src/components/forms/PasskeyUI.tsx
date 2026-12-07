"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";

type T = { title: string; hint: string; add: string; name: string; none: string; remove: string; added: string; unsupported: string; failed: string; signIn: string; or: string; created: string };
const supported = () => typeof window !== "undefined" && typeof window.PublicKeyCredential === "function";

/** M25-F04: passkey sign-in on the login page; hidden behind a note when the device cannot do WebAuthn. */
export function PasskeySignIn({ t }: { t: T }) {
  const router = useRouter();
  const [ok, setOk] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // Feature detection must run in the browser after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOk(supported());
  }, []);
  if (ok === null) return null;
  if (!ok) return <p className="mt-4 text-center text-xs text-muted" data-testid="passkey-unsupported">{t.unsupported}</p>;
  return (
    <div className="mt-4 space-y-2">
      <p className="text-center text-xs text-muted">{t.or}</p>
      <button
        type="button"
        className="btn-secondary w-full"
        data-testid="passkey-signin"
        onClick={async () => {
          setError(null);
          const r = await authClient.signIn.passkey().catch(() => ({ error: { message: "failed" } }));
          if (r?.error) {
            setError(t.failed);
            return;
          }
          router.replace("/app");
          router.refresh();
        }}
      >
        {t.signIn}
      </button>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}

type Key = { id: string; name?: string | null; createdAt?: string | Date | null };

/** M25-F04: enrol, list and remove passkeys in Settings. */
export function PasskeyManager({ t }: { t: T }) {
  const [ok, setOk] = useState<boolean | null>(null);
  const [keys, setKeys] = useState<Key[]>([]);
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const load = async () => {
    const r = await authClient.passkey.listUserPasskeys().catch(() => null);
    setKeys(((r?.data ?? []) as Key[]) || []);
  };
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOk(supported());
    void load();
  }, []);
  return (
    <section className="card space-y-3 p-5 sm:p-6" data-testid="passkeys">
      <h2 className="text-base font-semibold">{t.title}</h2>
      <p className="text-xs text-muted">{t.hint}</p>
      {keys.length === 0 ? (
        <p className="text-sm text-muted" data-testid="passkey-none">{t.none}</p>
      ) : (
        <ul className="divide-y divide-border text-sm" data-testid="passkey-list">
          {keys.map((k) => (
            <li key={k.id} className="flex items-center justify-between gap-2 py-2" data-testid="passkey-item">
              <span>{k.name || "Passkey"} {k.createdAt && <span className="text-xs text-muted">· {t.created} {String(new Date(k.createdAt).toISOString()).slice(0, 10)}</span>}</span>
              <button type="button" className="btn-secondary text-xs" data-testid="passkey-remove" onClick={async () => { await authClient.passkey.deletePasskey({ id: k.id }).catch(() => null); await load(); }}>{t.remove}</button>
            </li>
          ))}
        </ul>
      )}
      {ok === false && <p className="text-sm text-muted" data-testid="passkey-unsupported">{t.unsupported}</p>}
      {ok && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setMsg(null);
            const r = await authClient.passkey.addPasskey({ name: name.trim() || undefined }).catch(() => ({ error: { message: "failed" } }));
            if (r && "error" in r && r.error) {
              setMsg({ text: t.failed, error: true });
              return;
            }
            setMsg({ text: t.added, error: false });
            setName("");
            await load();
          }}
        >
          <label className="text-sm">{t.name}
            <input className="field-input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} data-testid="passkey-name" />
          </label>
          <button type="submit" className="btn-primary" data-testid="passkey-add">{t.add}</button>
        </form>
      )}
      {msg && <p className={`text-sm ${msg.error ? "text-danger" : "text-success"}`} role={msg.error ? "alert" : "status"} data-testid="passkey-msg">{msg.text}</p>}
    </section>
  );
}
