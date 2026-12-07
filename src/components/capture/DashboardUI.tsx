"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type W = "summary" | "cash" | "upcoming" | "trend" | "categories" | "budgets";

const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);

/** M01-F12: mask every amount; stored per user, so it survives a reload. */
export function MaskToggle({ t, workspaceId, mask }: { t: P5; workspaceId: string; mask: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn-secondary"
      disabled={busy}
      aria-pressed={mask}
      data-testid="dash-mask"
      onClick={async () => {
        setBusy(true);
        try {
          await api(`/workspaces/${workspaceId}/dashboard/prefs`, { method: "PUT", body: { mask: !mask } });
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      {mask ? t.dashboard.unmask : t.dashboard.mask}
    </button>
  );
}

/** M01-F12: reorder and hide widgets. */
export function CustomizePanel({ t, workspaceId, order, hidden }: { t: P5; workspaceId: string; order: W[]; hidden: W[] }) {
  const router = useRouter();
  const D = t.dashboard;
  const [o, setO] = useState(order);
  const [h, setH] = useState(new Set(hidden));
  const [msg, setMsg] = useState<string | null>(null);
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= o.length) return;
    const n = [...o];
    [n[i], n[j]] = [n[j], n[i]];
    setO(n);
  };
  return (
    <details className="card p-4 text-sm" data-testid="dash-customize">
      <summary className="cursor-pointer font-semibold">{D.customize}{hidden.length > 0 && <span className="ms-2 text-xs text-muted">({D.hiddenCount.replace("{count}", String(hidden.length))})</span>}</summary>
      <ol className="mt-3 space-y-2">
        {o.map((w, i) => (
          <li key={w} className="flex items-center gap-2" data-testid={`dash-cfg-${w}`}>
            <span className="min-w-40">{D.widgets[w]}</span>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={!h.has(w)} onChange={(e) => { const n = new Set(h); if (e.target.checked) n.delete(w); else n.add(w); setH(n); }} data-testid={`dash-vis-${w}`} />
              {D.visible}
            </label>
            <button type="button" className="chip bg-surface-2" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`${D.up}: ${D.widgets[w]}`} data-testid={`dash-up-${w}`}>↑</button>
            <button type="button" className="chip bg-surface-2" onClick={() => move(i, 1)} disabled={i === o.length - 1} aria-label={`${D.down}: ${D.widgets[w]}`}>↓</button>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          className="btn-primary"
          data-testid="dash-save"
          onClick={async () => {
            setMsg(null);
            try {
              await api(`/workspaces/${workspaceId}/dashboard/prefs`, { method: "PUT", body: { order: o, hidden: [...h] } });
              setMsg(D.saved);
              router.refresh();
            } catch (err) {
              setMsg(errText(t, err));
            }
          }}
        >
          {D.save}
        </button>
        {msg && <span role="status" className="text-xs text-muted">{msg}</span>}
      </div>
    </details>
  );
}
