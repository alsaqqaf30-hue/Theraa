"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError } from "@/components/forms/AuthForms";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type WsOption = { id: string; label: string };

export function SimulationBadge({ t }: { t: P5 }) {
  return <span className="chip bg-accent-soft font-semibold text-accent-ink" data-testid="simulation-badge">{t.simulationOnly}</span>;
}

export function WhatsAppLink({ t, linked, workspaces, prefs }: { t: P5; linked: string | null; workspaces: WsOption[]; prefs: { defaultTenantId: string | null; allowPreviews: boolean; allowReminders: boolean; allowSummaries: boolean } }) {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [p, setP] = useState(prefs);
  const fail = (err: unknown) => setError(err instanceof ApiClientError ? `${t.whatsapp.failed} (${err.message})` : t.whatsapp.failed);
  if (!linked) {
    return (
      <section className="card space-y-4 p-5 sm:p-6" data-testid="wa-link">
        <p className="text-sm text-muted">{t.whatsapp.notLinked}</p>
        <FormError message={error} />
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              const r = await api<{ message: string }>("/me/whatsapp", { method: "POST", body: { phone } });
              setCode(r.message);
            } catch (err) {
              fail(err);
            }
          }}
        >
          <div className="min-w-0 flex-1">
            <label htmlFor="wa-phone" className="field-label">{t.whatsapp.phone}</label>
            <input id="wa-phone" dir="ltr" inputMode="tel" className="field-input text-start" placeholder="+9715XXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} data-testid="wa-phone" />
          </div>
          <button type="submit" className="btn-primary" data-testid="wa-get-code">{t.whatsapp.getCode}</button>
        </form>
        {code && (
          <div className="rounded-xl border border-border p-4" data-testid="wa-code-box">
            <p className="text-sm">{t.whatsapp.codeSend}</p>
            <p className="tabular mt-2 text-2xl font-bold tracking-widest" dir="ltr" data-testid="wa-code">{code}</p>
          </div>
        )}
      </section>
    );
  }
  return (
    <section className="card space-y-4 p-5 sm:p-6" data-testid="wa-linked">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">{t.whatsapp.linked}: <span className="tabular font-semibold" dir="ltr">{linked}</span></p>
        <button type="button" className="btn-ghost text-danger" onClick={async () => { await api("/me/whatsapp", { method: "DELETE" }).catch(fail); router.refresh(); }} data-testid="wa-unlink">{t.whatsapp.unlink}</button>
      </div>
      <FormError message={error} />
      <div>
        <label htmlFor="wa-ws" className="field-label">{t.whatsapp.defaultWs}</label>
        <select id="wa-ws" className="field-input appearance-auto" value={p.defaultTenantId ?? ""} onChange={(e) => setP({ ...p, defaultTenantId: e.target.value || null })} data-testid="wa-default-ws">
          <option value="">{t.fields.choose}</option>
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>{w.label}</option>
          ))}
        </select>
        <p className="field-hint">{t.whatsapp.defaultWsHint}</p>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={p.allowPreviews} onChange={(e) => setP({ ...p, allowPreviews: e.target.checked })} /> {t.whatsapp.previews}</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={p.allowReminders} onChange={(e) => setP({ ...p, allowReminders: e.target.checked })} data-testid="wa-allow-reminders" /> {t.whatsapp.remindersOk}</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={p.allowSummaries} onChange={(e) => setP({ ...p, allowSummaries: e.target.checked })} data-testid="wa-allow-summaries" /> {t.whatsapp.summariesOk}</label>
      <button
        type="button"
        className="btn-primary"
        data-testid="wa-save"
        onClick={async () => {
          setError(null);
          try {
            await api("/me/whatsapp", { method: "PATCH", body: p });
            router.refresh();
          } catch (err) {
            fail(err);
          }
        }}
      >
        {t.whatsapp.savePrefs}
      </button>
    </section>
  );
}

export function WhatsAppSimulator({ t, defaultFrom }: { t: P5; defaultFrom: string }) {
  const router = useRouter();
  const [from, setFrom] = useState(defaultFrom);
  const [type, setType] = useState<"text" | "audio" | "image">("text");
  const [body, setBody] = useState("");
  const [forge, setForge] = useState(false);
  const [last, setLast] = useState<{ messageId: string; from: string; type: "text" | "audio" | "image"; body: string } | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (repeat: boolean) => {
    setError(null);
    const payload = repeat && last ? last : { messageId: undefined, from, type, body };
    try {
      const r = await api<{ messageId: string; status: number; outcomes: string[] }>("/me/whatsapp/simulate", {
        method: "POST",
        body: { from: payload.from, type: payload.type, ...(payload.type === "text" ? { body: payload.body } : payload.type === "image" ? { imageText: payload.body || undefined } : { transcript: payload.body || undefined }), ...(payload.messageId ? { messageId: payload.messageId } : {}), forge: repeat ? false : forge },
      });
      setLast({ messageId: r.messageId, from: payload.from, type: payload.type, body: payload.body });
      setResult(`HTTP ${r.status} · ${r.outcomes.join(", ")}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : t.whatsapp.failed);
    }
  };
  return (
    <section className="card space-y-4 border-dashed p-5 sm:p-6" data-testid="wa-simulator">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">{t.whatsapp.simulator}</h2>
        <SimulationBadge t={t} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="sim-from" className="field-label">{t.whatsapp.simFrom}</label>
          <input id="sim-from" dir="ltr" className="field-input text-start" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="sim-from" />
        </div>
        <div>
          <label htmlFor="sim-type" className="field-label">{t.whatsapp.simType}</label>
          <select id="sim-type" className="field-input appearance-auto" value={type} onChange={(e) => setType(e.target.value as "text" | "audio" | "image")} data-testid="sim-type">
            <option value="text">{t.whatsapp.simText}</option>
            <option value="audio">{t.whatsapp.simAudio}</option>
            <option value="image">{t.whatsapp.simImage}</option>
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="sim-body" className="field-label">{t.whatsapp.simBody}</label>
        <textarea id="sim-body" className="field-input min-h-16" maxLength={type === "image" ? 5000 : 500} value={body} onChange={(e) => setBody(e.target.value)} data-testid="sim-body" />
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={forge} onChange={(e) => setForge(e.target.checked)} data-testid="sim-forge" /> {t.whatsapp.simForge}</label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" onClick={() => run(false)} data-testid="sim-send">{t.whatsapp.simSend}</button>
        <button type="button" className="btn-secondary" disabled={!last} onClick={() => run(true)} data-testid="sim-repeat">{t.whatsapp.simRepeat}</button>
      </div>
      <FormError message={error} />
      {result && <p className="tabular rounded-lg bg-surface-2 p-3 text-sm" dir="ltr" data-testid="sim-result">{t.whatsapp.result}: {result}</p>}
    </section>
  );
}

type Slot = { slot: "10:00" | "15:00" | "22:00"; enabled: boolean; channel: "in_app" | "whatsapp" | "call" | "push" };

export function ReminderSettingsForm({ t, initial, workspaces, simulation }: { t: P5; initial: { tenantId: string | null; paused: boolean; slots: Slot[] }; workspaces: WsOption[]; simulation: boolean }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runAt, setRunAt] = useState(() => {
    const d = new Date(Date.now() + 4 * 3600_000);
    return d.toISOString().slice(0, 16);
  });
  const setSlot = (i: number, patch: Partial<Slot>) => setS({ ...s, slots: s.slots.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <>
      <section className="card space-y-4 p-5 sm:p-6" data-testid="reminder-settings">
        <FormError message={error} />
        <div>
          <label htmlFor="rem-ws" className="field-label">{t.reminders.workspace}</label>
          <select id="rem-ws" className="field-input appearance-auto" value={s.tenantId ?? ""} onChange={(e) => setS({ ...s, tenantId: e.target.value || null })} data-testid="rem-ws">
            <option value="">{t.fields.choose}</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>{w.label}</option>
            ))}
          </select>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-start text-xs text-muted">
              <th className="py-2 text-start">{t.reminders.slot}</th>
              <th className="py-2 text-start">{t.reminders.enabled}</th>
              <th className="py-2 text-start">{t.reminders.channel}</th>
            </tr>
          </thead>
          <tbody>
            {s.slots.map((x, i) => (
              <tr key={x.slot} className="border-t border-border" data-testid="rem-slot" data-slot={x.slot}>
                <td className="py-2">{t.reminders.labels[x.slot]}</td>
                <td className="py-2"><input type="checkbox" checked={x.enabled} onChange={(e) => setSlot(i, { enabled: e.target.checked })} aria-label={`${t.reminders.enabled} ${t.reminders.labels[x.slot]}`} data-testid="rem-enabled" /></td>
                <td className="py-2">
                  <select className="field-input min-h-9 appearance-auto py-1" value={x.channel} onChange={(e) => setSlot(i, { channel: e.target.value as Slot["channel"] })} data-testid="rem-channel">
                    {(["in_app", "push", "whatsapp", "call"] as const).map((c) => (
                      <option key={c} value={c}>{t.reminders.channels[c]}</option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.paused} onChange={(e) => setS({ ...s, paused: e.target.checked })} /> {t.reminders.paused}</label>
        <p className="text-xs text-muted">{t.reminders.callNote}</p>
        <button
          type="button"
          className="btn-primary"
          data-testid="rem-save"
          onClick={async () => {
            setError(null);
            try {
              await api("/me/reminders", { method: "PUT", body: { tenantId: s.tenantId, paused: s.paused, slots: s.slots } });
              setMsg(t.reminders.saved);
              router.refresh();
            } catch (err) {
              setError(err instanceof ApiClientError ? err.message : t.whatsapp.failed);
            }
          }}
        >
          {t.reminders.save}
        </button>
        {msg && <p className="text-sm text-success" role="status">{msg}</p>}
      </section>
      {simulation && (
        <section className="card space-y-3 border-dashed p-5 sm:p-6" data-testid="rem-simulator">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{t.reminders.runNow}</h2>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="rem-at" className="field-label">{t.reminders.runAt}</label>
              <input id="rem-at" type="datetime-local" dir="ltr" className="field-input text-start" value={runAt} onChange={(e) => setRunAt(e.target.value)} data-testid="rem-at" />
            </div>
            <button
              type="button"
              className="btn-secondary"
              data-testid="rem-run"
              onClick={async () => {
                setError(null);
                try {
                  const r = await api<unknown[]>("/me/reminders/run", { method: "POST", body: { at: `${runAt}:00+04:00` } });
                  setMsg(`${r.length} run(s)`);
                  router.refresh();
                } catch (err) {
                  setError(err instanceof ApiClientError ? err.message : t.whatsapp.failed);
                }
              }}
            >
              {t.reminders.run}
            </button>
          </div>
        </section>
      )}
    </>
  );
}
