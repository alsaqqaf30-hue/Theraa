"use client";

import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useState } from "react";
import { api, ApiClientError } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { withBasePath } from "@/lib/base-path";
import type { Dictionary } from "@/lib/i18n";

type TF = Dictionary["p5"]["twoFactor"];
type PV = Dictionary["p5"]["privacy"];

/** M25-F03: the code step after email + password when two-step sign-in is on. */
export function TwoFactorStep({ t, onDone }: { t: TF; onDone: () => void }) {
  const [backup, setBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  return (
    <form
      className="space-y-4"
      data-testid="tf-step"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        setPending(true);
        const code = String(new FormData(e.currentTarget).get("code") ?? "").trim();
        const r = backup ? await authClient.twoFactor.verifyBackupCode({ code }) : await authClient.twoFactor.verifyTotp({ code });
        setPending(false);
        if (r.error) {
          setError(t.badCode);
          return;
        }
        onDone();
      }}
    >
      <h2 className="text-lg font-semibold">{t.codeTitle}</h2>
      <p className="text-sm text-muted">{t.codeHint}</p>
      <input
        key={backup ? "b" : "a"}
        name="code"
        className="field-input text-center tracking-widest"
        dir="ltr"
        inputMode={backup ? "text" : "numeric"}
        autoComplete="one-time-code"
        maxLength={backup ? 40 : 6}
        placeholder={backup ? t.backupCode : "000000"}
        required
        autoFocus
        data-testid="tf-code"
      />
      {error && <p className="text-sm text-danger" role="alert" data-testid="tf-error">{error}</p>}
      <button type="submit" className="btn-primary w-full" disabled={pending} data-testid="tf-submit">{t.confirm}</button>
      <button type="button" className="text-xs font-medium text-accent-ink underline" onClick={() => setBackup(!backup)} data-testid="tf-toggle-backup">
        {backup ? t.useApp : t.useBackup}
      </button>
    </form>
  );
}

/** M25-F03: turn two-step sign-in on (password → scan → code) or off (password). */
export function TwoFactorManager({ t, enabled }: { t: TF; enabled: boolean }) {
  const router = useRouter();
  const [setup, setSetup] = useState<{ uri: string; qr: string; secret: string; backup: string[] } | null>(null);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  return (
    <section className="card space-y-3 p-5 sm:p-6" data-testid="two-factor">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t.title}</h2>
        <span className={`chip ${enabled ? "bg-success/10 text-success" : "bg-accent-soft text-accent-ink"}`} data-testid="tf-state">{enabled ? t.on : t.off}</span>
      </div>
      <p className="text-xs text-muted">{t.hint}</p>
      {!setup && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setMsg(null);
            const password = String(new FormData(e.currentTarget).get("password") ?? "");
            if (enabled) {
              const r = await authClient.twoFactor.disable({ password });
              if (r.error) return setMsg({ text: t.failed, error: true });
              setMsg({ text: t.disabled, error: false });
              router.refresh();
              return;
            }
            const r = await authClient.twoFactor.enable({ password, method: "totp" });
            if (r.error || !r.data || !("totpURI" in r.data)) return setMsg({ text: t.failed, error: true });
            const uri = r.data.totpURI;
            setSetup({ uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 200 }), secret: new URL(uri).searchParams.get("secret") ?? "", backup: r.data.backupCodes });
          }}
        >
          <label className="text-sm">{t.password}
            <input name="password" type="password" autoComplete="current-password" required className="field-input" data-testid="tf-password" />
          </label>
          <button type="submit" className={enabled ? "btn-secondary" : "btn-primary"} data-testid={enabled ? "tf-disable" : "tf-enable"}>{enabled ? t.disable : t.enable}</button>
        </form>
      )}
      {setup && (
        <div className="space-y-3" data-testid="tf-setup">
          <p className="text-sm">{t.scan}</p>
          {/* eslint-disable-next-line @next/next/no-img-element -- data: URL generated in the browser */}
          <img src={setup.qr} alt="QR" width={200} height={200} className="rounded-lg border border-border bg-white p-1" />
          <p className="text-xs text-muted">{t.manual} <code dir="ltr" className="select-all break-all" data-testid="tf-secret">{setup.secret}</code></p>
          <div>
            <h3 className="text-sm font-semibold">{t.backupTitle}</h3>
            <p className="text-xs text-muted">{t.backupHint}</p>
            <ul className="mt-1 grid grid-cols-2 gap-1 font-mono text-xs" dir="ltr" data-testid="tf-backup">
              {setup.backup.map((c) => <li key={c}>{c}</li>)}
            </ul>
          </div>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const code = String(new FormData(e.currentTarget).get("code") ?? "").trim();
              const r = await authClient.twoFactor.verifyTotp({ code });
              if (r.error) return setMsg({ text: t.badCode, error: true });
              setSetup(null);
              setMsg({ text: t.enabled, error: false });
              router.refresh();
            }}
          >
            <label className="text-sm">{t.code}
              <input name="code" className="field-input" dir="ltr" inputMode="numeric" maxLength={6} required data-testid="tf-verify-code" />
            </label>
            <button type="submit" className="btn-primary" data-testid="tf-verify">{t.verify}</button>
          </form>
        </div>
      )}
      {msg && <p className={`text-sm ${msg.error ? "text-danger" : "text-success"}`} role={msg.error ? "alert" : "status"} data-testid="tf-msg">{msg.text}</p>}
    </section>
  );
}

type Ws = { id: string; name: string; kind: string; canExport: boolean };
type Plan = { purge: { id: string; name: string }[]; leave: { id: string; name: string }[]; blockers: { id: string; name: string }[] };
type Req = { status: string; scheduledFor: string } | null;

/** M25-F12 export + M25-F11 deletion, both behind the 15-minute step-up (M25-F03). */
export function PrivacyPanel({ t, workspaces, recent, plan, request, email, backupDays, locale }: { t: PV; workspaces: Ws[]; recent: boolean; plan: Plan; request: Req; email: string; backupDays: number; locale: string }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [delMsg, setDelMsg] = useState<{ text: string; error: boolean } | null>(null);
  const pending = request?.status === "pending" ? request : null;
  const date = (iso: string) => new Date(iso).toLocaleDateString(locale === "ar" ? "ar-AE" : "en-GB", { dateStyle: "long" });
  return (
    <div className="space-y-6">
      <p className={`rounded-xl border px-3 py-2 text-sm ${recent ? "border-success/30 text-success" : "border-danger/30 text-danger"}`} data-testid="pv-stepup">{recent ? t.reauthOk : t.reauth}</p>
      <section className="card space-y-3 p-5 sm:p-6" data-testid="pv-export">
        <h2 className="text-base font-semibold">{t.exportTitle}</h2>
        <p className="text-xs text-muted">{t.exportHint}</p>
        <form
          className="space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setMsg(null);
            const f = new FormData(e.currentTarget);
            const ids = f.getAll("ws").map(String);
            const res = await fetch(withBasePath("/api/v1/me/export"), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ workspaceIds: ids, includeSettings: f.get("settings") === "1" }),
            });
            if (!res.ok) {
              const body = await res.json().catch(() => null);
              return setMsg({ text: body?.error?.code === "REAUTH_REQUIRED" ? t.reauth : t.failed, error: true });
            }
            const blob = await res.blob();
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "tharaa-export.json";
            a.click();
            URL.revokeObjectURL(a.href);
            setMsg({ text: t.exported, error: false });
          }}
        >
          <ul className="space-y-1 text-sm">
            {workspaces.map((w) => (
              <li key={w.id}>
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="ws" value={w.id} defaultChecked={w.canExport} disabled={!w.canExport} data-testid="pv-ws" />
                  {w.name} {!w.canExport && <span className="text-xs text-muted">· {t.noPermission}</span>}
                </label>
              </li>
            ))}
            <li>
              <label className="flex items-center gap-2"><input type="checkbox" name="settings" value="1" defaultChecked data-testid="pv-settings" /> {t.exportSettings}</label>
            </li>
          </ul>
          <button type="submit" className="btn-primary" data-testid="pv-export-submit">{t.exportButton}</button>
        </form>
        {msg && <p className={`text-sm ${msg.error ? "text-danger" : "text-success"}`} role={msg.error ? "alert" : "status"} data-testid="pv-export-msg">{msg.text}</p>}
      </section>

      <section className="card space-y-3 p-5 sm:p-6" data-testid="pv-delete">
        <h2 className="text-base font-semibold">{t.deleteTitle}</h2>
        <p className="text-xs text-muted">{t.deleteHint}</p>
        <ul className="space-y-1 text-sm">
          {plan.purge.map((w) => <li key={w.id} data-testid="pv-purge">{w.name}: <span className="text-danger">{t.deletePurge}</span></li>)}
          {plan.leave.map((w) => <li key={w.id} data-testid="pv-leave">{w.name}: <span className="text-muted">{t.deleteLeave}</span></li>)}
          {plan.blockers.map((w) => <li key={w.id} data-testid="pv-blocker">{w.name}: <span className="font-medium text-danger">{t.deleteBlocked}</span></li>)}
        </ul>
        <p className="text-xs text-muted" data-testid="pv-exceptions">{t.exceptions.replace("{days}", String(backupDays))}</p>
        {pending ? (
          <div className="space-y-2">
            <p className="text-sm font-medium" data-testid="pv-pending">{t.pending.replace("{date}", date(pending.scheduledFor))}</p>
            <button
              type="button"
              className="btn-secondary"
              data-testid="pv-cancel"
              onClick={async () => {
                try {
                  await api("/me/deletion", { method: "DELETE" });
                  setDelMsg({ text: t.cancelled, error: false });
                  router.refresh();
                } catch {
                  setDelMsg({ text: t.failed, error: true });
                }
              }}
            >
              {t.cancel}
            </button>
          </div>
        ) : (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              setDelMsg(null);
              const confirmEmail = String(new FormData(e.currentTarget).get("confirmEmail") ?? "");
              try {
                await api("/me/deletion", { method: "POST", body: { confirmEmail } });
                router.refresh();
              } catch (err) {
                setDelMsg({ text: err instanceof ApiClientError && err.code === "REAUTH_REQUIRED" ? t.reauth : t.failed, error: true });
              }
            }}
          >
            <label className="text-sm">{t.deleteConfirm}
              <input name="confirmEmail" type="email" dir="ltr" required placeholder={email} className="field-input" data-testid="pv-confirm" />
            </label>
            <button type="submit" className="btn-danger" disabled={plan.blockers.length > 0} data-testid="pv-delete-submit">{t.deleteButton}</button>
          </form>
        )}
        {delMsg && <p className={`text-sm ${delMsg.error ? "text-danger" : "text-success"}`} role={delMsg.error ? "alert" : "status"} data-testid="pv-delete-msg">{delMsg.text}</p>}
      </section>
    </div>
  );
}
