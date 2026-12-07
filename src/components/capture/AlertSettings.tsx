"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type Prefs = { tenantId: string | null; budgetAlerts: boolean; summaryFrequency: "off" | "daily" | "weekly" | "monthly"; channel: "push" | "whatsapp"; budgetThreshold: number; summaryHour: number; billReminders: boolean; billDaysBefore: number; quietStart: number | null; quietEnd: number | null };
type LogRow = { id: string; kind: string; channel: string; status: string; detail: string | null; createdAt: string };

/** Opt-in budget threshold alerts and periodic summaries (M11-F15 / M11-F17). */
export function AlertSettings({ t, initial, workspaces, log }: { t: P5; initial: Prefs; workspaces: { id: string; label: string }[]; log: LogRow[] }) {
  const router = useRouter();
  const a = t.alerts;
  const [p, setP] = useState<Prefs>({ ...initial, tenantId: initial.tenantId ?? workspaces[0]?.id ?? null });
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (x: Partial<Prefs>) => setP({ ...p, ...x });
  return (
    <section className="card space-y-4 p-5 sm:p-6" data-testid="alert-settings">
      <div>
        <h2 className="text-base font-semibold">{a.title}</h2>
        <p className="text-sm text-muted">{a.subtitle}</p>
      </div>
      <form
        className="space-y-3 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setMsg(null);
          try {
            await api("/me/notifications", { method: "PUT", body: p });
            setMsg(a.saved);
            router.refresh();
          } catch (err) {
            setMsg(err instanceof ApiClientError ? err.message : t.drafts.failed);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="block space-y-1">
          <span className="font-medium">{a.workspace}</span>
          <select className="input" value={p.tenantId ?? ""} onChange={(e) => set({ tenantId: e.target.value || null })} data-testid="alert-workspace">
            <option value="">{a.none}</option>
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
          </select>
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={p.budgetAlerts} onChange={(e) => set({ budgetAlerts: e.target.checked })} data-testid="alert-budget" />
          <span>{a.budgetAlerts}</span>
        </label>
        {p.budgetAlerts && (
          <label className="block space-y-1 ps-6">
            <span>{a.threshold}</span>
            <select className="input" value={p.budgetThreshold} onChange={(e) => set({ budgetThreshold: Number(e.target.value) })} data-testid="alert-threshold">
              {[50, 60, 70, 75, 80, 90, 95].map((n) => <option key={n} value={n}>{n}%</option>)}
            </select>
          </label>
        )}
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={p.billReminders} onChange={(e) => set({ billReminders: e.target.checked })} data-testid="alert-bills" />
          <span>{a.bills}</span>
        </label>
        {p.billReminders && (
          <label className="block space-y-1 ps-6">
            <span>{a.billDays}</span>
            <select className="input" value={p.billDaysBefore} onChange={(e) => set({ billDaysBefore: Number(e.target.value) })} data-testid="alert-bill-days">
              {[0, 1, 2, 3, 5, 7].map((n) => <option key={n} value={n}>{a.daysBefore[String(n) as keyof typeof a.daysBefore]}</option>)}
            </select>
          </label>
        )}
        <label className="block space-y-1">
          <span className="font-medium">{a.summary}</span>
          <select className="input" value={p.summaryFrequency} onChange={(e) => set({ summaryFrequency: e.target.value as Prefs["summaryFrequency"] })} data-testid="alert-summary">
            {(["off", "daily", "weekly", "monthly"] as const).map((f) => <option key={f} value={f}>{a.freq[f]}</option>)}
          </select>
        </label>
        {p.summaryFrequency !== "off" && (
          <label className="block space-y-1 ps-6">
            <span>{a.hour}</span>
            <select className="input" value={p.summaryHour} onChange={(e) => set({ summaryHour: Number(e.target.value) })} data-testid="alert-hour">
              {Array.from({ length: 17 }, (_, i) => i + 6).map((h) => <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>)}
            </select>
          </label>
        )}
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={p.quietStart != null} onChange={(e) => set(e.target.checked ? { quietStart: 22, quietEnd: 7 } : { quietStart: null, quietEnd: null })} data-testid="alert-quiet" />
          <span>{a.quiet}</span>
        </label>
        {p.quietStart != null && (
          <div className="flex flex-wrap items-center gap-2 ps-6">
            <span>{a.quietFrom}</span>
            <select className="input" value={p.quietStart} onChange={(e) => set({ quietStart: Number(e.target.value) })} data-testid="alert-quiet-start">
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>)}
            </select>
            <span>{a.quietTo}</span>
            <select className="input" value={p.quietEnd ?? 7} onChange={(e) => set({ quietEnd: Number(e.target.value) })} data-testid="alert-quiet-end">
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>)}
            </select>
          </div>
        )}
        <fieldset className="space-y-1">
          <legend className="font-medium">{a.channel}</legend>
          {(["push", "whatsapp"] as const).map((c) => (
            <label key={c} className="flex items-center gap-2">
              <input type="radio" name="alert-channel" checked={p.channel === c} onChange={() => set({ channel: c })} data-testid={`alert-channel-${c}`} />
              <span>{a.channels[c]}</span>
            </label>
          ))}
        </fieldset>
        <button type="submit" className="btn-primary" disabled={busy} data-testid="alert-save">{a.save}</button>
        {msg && <p className="text-xs text-muted" role="status" data-testid="alert-msg">{msg}</p>}
      </form>
      <div>
        <h3 className="mb-2 font-semibold">{a.history}</h3>
        {log.length === 0 ? <p className="text-sm text-muted">{a.noneYet}</p> : (
          <ul className="space-y-1 text-sm" data-testid="alert-log">
            {log.map((r) => (
              <li key={r.id} className="flex flex-wrap gap-x-3">
                <span className="tabular text-muted" dir="ltr">{r.createdAt.slice(0, 16).replace("T", " ")}</span>
                <span>{a.kinds[r.kind as keyof typeof a.kinds] ?? r.kind}</span>
                <span className="font-semibold">{r.status}</span>
                {r.detail && <span className="text-xs text-muted">{r.detail}</span>}
                {r.status === "simulated" && <span className="text-xs text-muted">{t.simulationOnly}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

type Candidate = { key: string; description: string; categoryId: string | null; financialAccountId: string | null; currency: string; amount: string; frequency: "weekly" | "monthly" | "yearly"; occurrences: number; lastDate: string; nextDate: string };

/** One-click "add as commitment" for detected recurring payments (uses the normal commitments API). */
export function RecurringSuggestions({ t, workspaceId, items, canAdd }: { t: P5; workspaceId: string; items: Candidate[]; canAdd: boolean }) {
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const router = useRouter();
  const r = t.recurring;
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [err, setErr] = useState<string | null>(null);
  const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? "");
  return (
    <section className="space-y-3" aria-labelledby="rec-h" data-testid="recurring-section">
      <h2 id="rec-h" className="text-lg font-semibold">{r.title}</h2>
      <p className="text-sm text-muted">{r.subtitle}</p>
      {items.length === 0 ? <p className="card p-4 text-sm text-muted" data-testid="recurring-empty">{r.none}</p> : (
        <ul className="card divide-y divide-border">
          {items.filter((c) => !hidden[c.key]).map((c) => (
            <li key={c.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 text-sm" data-testid="recurring-row">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{c.description}</span>
                <span className="block text-xs text-muted">
                  {r.freq[c.frequency]} · {fill(r.seen, { n: String(c.occurrences), date: c.lastDate })} · {fill(r.next, { date: c.nextDate })}
                </span>
              </span>
              <span className="tabular font-semibold">{c.amount} {c.currency}</span>
              {canAdd && (done[c.key] ? <span className="text-success">{r.added}</span> : (
                <button
                  type="button"
                  className="btn-ghost"
                  data-testid="recurring-add"
                  onClick={async () => {
                    setErr(null);
                    try {
                      await api(`/workspaces/${workspaceId}/commitments`, {
                        method: "POST",
                        body: { kind: "expense", name: c.description, amount: c.amount, currency: c.currency, categoryId: c.categoryId, financialAccountId: c.financialAccountId, frequency: c.frequency, interval: 1, startDate: c.nextDate },
                      });
                      setDone({ ...done, [c.key]: true });
                      router.refresh();
                    } catch (e) {
                      setErr(e instanceof ApiClientError ? e.message : t.drafts.failed);
                    }
                  }}
                >
                  {r.add}
                </button>
              ))}
              {canAdd && !done[c.key] && (
                <button
                  type="button"
                  className="btn-ghost text-muted"
                  data-testid="recurring-dismiss"
                  onClick={async () => {
                    setErr(null);
                    try {
                      await api(`/workspaces/${workspaceId}/recurring`, { method: "POST", body: { key: c.key } });
                      setHidden({ ...hidden, [c.key]: true });
                    } catch (e) {
                      setErr(e instanceof ApiClientError ? e.message : t.drafts.failed);
                    }
                  }}
                >
                  {r.dismiss}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {err && <p className="text-sm text-danger" role="alert">{err}</p>}
    </section>
  );
}
