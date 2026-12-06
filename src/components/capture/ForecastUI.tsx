"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);

export function ScenarioForm({ t, workspaceId, today }: { t: P5; workspaceId: string; today: string }) {
  const router = useRouter();
  const F = t.forecast;
  const blank = { name: "", variant: "custom", monthlyIncome: "", monthlyExpense: "", incomeGrowthPct: "", expenseChangePct: "", reserve: "", weight: false, high: "90", medium: "50", low: "20", wType: "purchase", wLabel: "", wDate: today, wAmount: "", wMonths: "12" };
  const [v, setV] = useState(blank);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  return (
    <form
      className="card grid gap-3 p-4 text-sm sm:grid-cols-3"
      data-testid="scenario-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        try {
          const s = await api<{ id: string }>(`/workspaces/${workspaceId}/forecast/scenarios`, {
            method: "POST",
            body: {
              name: v.name, variant: v.variant,
              assumptions: {
                monthlyIncome: v.monthlyIncome || null, monthlyExpense: v.monthlyExpense || null, incomeGrowthPct: v.incomeGrowthPct || null, expenseChangePct: v.expenseChangePct || null,
                reserve: v.reserve || null, weightReceivables: v.weight, confidencePct: v.weight ? { high: Number(v.high), medium: Number(v.medium), low: Number(v.low) } : null,
                whatIf: v.wLabel && v.wAmount ? [{ type: v.wType, label: v.wLabel, date: v.wDate, amount: v.wAmount, months: v.wType === "expense" || v.wType === "loan" ? Number(v.wMonths) : null }] : [],
              },
            },
          });
          setV(blank);
          router.push(`?scenarioId=${s.id}`);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        }
      }}
    >
      <h2 className="font-semibold sm:col-span-3">{F.newScenario}</h2>
      <input className="input" required maxLength={60} placeholder={F.name} value={v.name} onChange={(e) => set({ name: e.target.value })} data-testid="sc-name" />
      <select className="input" value={v.variant} onChange={(e) => set({ variant: e.target.value })}>
        {(["base", "best", "worst", "custom"] as const).map((k) => <option key={k} value={k}>{F.variants[k]}</option>)}
      </select>
      <input className="input" inputMode="decimal" placeholder={F.reserve} value={v.reserve} onChange={(e) => set({ reserve: e.target.value })} data-testid="sc-reserve" />
      <input className="input" inputMode="decimal" placeholder={F.monthlyIncome} value={v.monthlyIncome} onChange={(e) => set({ monthlyIncome: e.target.value })} />
      <input className="input" inputMode="decimal" placeholder={F.monthlyExpense} value={v.monthlyExpense} onChange={(e) => set({ monthlyExpense: e.target.value })} data-testid="sc-expense" />
      <input className="input" inputMode="decimal" placeholder={F.expenseChange} value={v.expenseChangePct} onChange={(e) => set({ expenseChangePct: e.target.value })} />
      <input className="input" inputMode="decimal" placeholder={F.incomeGrowth} value={v.incomeGrowthPct} onChange={(e) => set({ incomeGrowthPct: e.target.value })} />
      <label className="flex items-center gap-2"><input type="checkbox" checked={v.weight} onChange={(e) => set({ weight: e.target.checked })} /> {F.weight}</label>
      {v.weight && (
        <div className="flex items-center gap-1">
          <span className="text-xs">{F.confidence}</span>
          {(["high", "medium", "low"] as const).map((k) => <input key={k} className="input w-14" inputMode="numeric" value={v[k]} onChange={(e) => set({ [k]: e.target.value })} />)}
        </div>
      )}
      <fieldset className="grid gap-2 rounded border border-border p-2 sm:col-span-3 sm:grid-cols-5">
        <legend className="px-1 text-xs">{F.whatIf}</legend>
        <select className="input" value={v.wType} onChange={(e) => set({ wType: e.target.value })} data-testid="sc-w-type">
          {(["purchase", "expense", "income", "loan"] as const).map((k) => <option key={k} value={k}>{F.whatIfTypes[k]}</option>)}
        </select>
        <input className="input" maxLength={80} placeholder={F.label} value={v.wLabel} onChange={(e) => set({ wLabel: e.target.value })} data-testid="sc-w-label" />
        <input className="input" type="date" value={v.wDate} onChange={(e) => set({ wDate: e.target.value })} data-testid="sc-w-date" />
        <input className="input" inputMode="decimal" placeholder={F.amount} value={v.wAmount} onChange={(e) => set({ wAmount: e.target.value })} data-testid="sc-w-amount" />
        {(v.wType === "expense" || v.wType === "loan") && <input className="input" inputMode="numeric" placeholder={F.months} value={v.wMonths} onChange={(e) => set({ wMonths: e.target.value })} />}
      </fieldset>
      <button className="btn-primary sm:col-span-3" type="submit" data-testid="sc-save">{F.save}</button>
      {msg && <p className="text-danger sm:col-span-3" role="alert">{msg}</p>}
    </form>
  );
}

export function SnapshotButton({ t, workspaceId, endDate, scenarioId }: { t: P5; workspaceId: string; endDate: string; scenarioId: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn-secondary"
      disabled={busy}
      data-testid="fc-snapshot"
      onClick={async () => {
        setBusy(true);
        try {
          await api(`/workspaces/${workspaceId}/forecast/snapshots`, { method: "POST", body: { endDate, scenarioId } });
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      {t.forecast.snapshot}
    </button>
  );
}
