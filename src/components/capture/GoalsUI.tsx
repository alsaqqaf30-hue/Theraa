"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type Goal = {
  id: string; kind: "target" | "emergency"; name: string; currency: string; target: string; saved: string; remaining: string; percent: number;
  dueDate: string | null; priority: number; monthsLeft: number | null; requiredMonthly: string | null; requiredWeekly: string | null;
  linkedAccountId: string | null; emergencyMonths: number | null; essentialMonthly: string | null; status: "active" | "completed" | "archived";
};
type Account = { id: string; name: string; currency: string };
const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);
const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));

export function GoalForm({ t, workspaceId, baseCurrency, accounts, canSuggest }: { t: P5; workspaceId: string; baseCurrency: string; accounts: Account[]; canSuggest: boolean }) {
  const router = useRouter();
  const g = t.goals;
  const blank = { kind: "target" as "target" | "emergency", name: "", amount: "", dueDate: "", priority: "2", emergencyMonths: "3", essentialMonthly: "", linkedAccountId: "" };
  const [v, setV] = useState(blank);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  return (
    <form
      className="card grid gap-3 p-4 sm:grid-cols-3"
      data-testid="goal-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        try {
          await api(`/workspaces/${workspaceId}/goals`, {
            method: "POST",
            body: {
              kind: v.kind, name: v.name || (v.kind === "emergency" ? g.emergencyName : ""), currency: baseCurrency,
              amount: v.kind === "target" ? v.amount : null, dueDate: v.dueDate || null, priority: Number(v.priority),
              emergencyMonths: v.kind === "emergency" ? Number(v.emergencyMonths) : null, essentialMonthly: v.kind === "emergency" ? v.essentialMonthly : null,
              linkedAccountId: v.linkedAccountId || null,
            },
          });
          setV(blank);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        }
      }}
    >
      <h2 className="font-semibold sm:col-span-3">{g.add}</h2>
      <label className="block"><span className="field-label">{g.kind}</span>
        <select className="field-input appearance-auto" value={v.kind} onChange={(e) => set({ kind: e.target.value as "target" | "emergency" })} data-testid="goal-kind">
          <option value="target">{g.kinds.target}</option>
          <option value="emergency">{g.kinds.emergency}</option>
        </select>
      </label>
      <label className="block"><span className="field-label">{g.name}</span>
        <input className="field-input" value={v.name} maxLength={120} required={v.kind === "target"} onChange={(e) => set({ name: e.target.value })} data-testid="goal-name" />
      </label>
      {v.kind === "target" ? (
        <label className="block"><span className="field-label">{fill(g.target, { currency: baseCurrency })}</span>
          <input className="field-input tabular text-start" dir="ltr" inputMode="decimal" required value={v.amount} onChange={(e) => set({ amount: e.target.value })} data-testid="goal-amount" />
        </label>
      ) : (
        <>
          <label className="block"><span className="field-label">{g.months}</span>
            <input type="number" min={1} max={24} className="field-input tabular text-start" dir="ltr" value={v.emergencyMonths} onChange={(e) => set({ emergencyMonths: e.target.value })} data-testid="goal-months" />
          </label>
          <label className="block"><span className="field-label">{fill(g.essential, { currency: baseCurrency })}</span>
            <span className="flex gap-2">
              <input className="field-input tabular text-start" dir="ltr" inputMode="decimal" required value={v.essentialMonthly} onChange={(e) => set({ essentialMonthly: e.target.value })} data-testid="goal-essential" />
              {canSuggest && (
                <button type="button" className="btn-ghost text-xs" data-testid="goal-suggest-essential" onClick={async () => {
                  try { const r = await api<{ monthlyAverage: string }>(`/workspaces/${workspaceId}/goals/essential`); set({ essentialMonthly: r.monthlyAverage }); } catch (err) { setMsg(errText(t, err)); }
                }}>{g.useAverage}</button>
              )}
            </span>
          </label>
        </>
      )}
      <label className="block"><span className="field-label">{g.due}</span>
        <input type="date" className="field-input text-start" dir="ltr" value={v.dueDate} onChange={(e) => set({ dueDate: e.target.value })} data-testid="goal-due" />
      </label>
      <label className="block"><span className="field-label">{g.priority}</span>
        <select className="field-input appearance-auto" value={v.priority} onChange={(e) => set({ priority: e.target.value })} data-testid="goal-priority">
          <option value="1">{g.priorities[1]}</option><option value="2">{g.priorities[2]}</option><option value="3">{g.priorities[3]}</option>
        </select>
      </label>
      <label className="block"><span className="field-label">{g.account}</span>
        <select className="field-input appearance-auto" value={v.linkedAccountId} onChange={(e) => set({ linkedAccountId: e.target.value })} data-testid="goal-account">
          <option value="">{g.noAccount}</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <div className="flex items-end sm:col-span-3"><button type="submit" className="btn-primary" data-testid="goal-create">{g.create}</button></div>
      {msg && <p className="text-sm text-danger sm:col-span-3" role="alert">{msg}</p>}
    </form>
  );
}

export function GoalCard({ t, workspaceId, goal, accounts, canManage, today, children }: { t: P5; workspaceId: string; goal: Goal; accounts: Account[]; canManage: boolean; today: string; children?: ReactNode }) {
  const router = useRouter();
  const g = t.goals;
  const [mode, setMode] = useState<"none" | "contribute" | "withdraw" | "scenario">("none");
  const [amount, setAmount] = useState("");
  const [from, setFrom] = useState("");
  const [monthly, setMonthly] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => { setError(null); try { await fn(); } catch (err) { setError(errText(t, err)); } };
  const width = Math.min(100, goal.percent);
  return (
    <li className="card space-y-2 p-4 text-sm" data-testid="goal-card" data-status={goal.status}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-base font-semibold">{goal.name}</span>
        <span className="chip bg-surface-2 text-muted">{g.priorities[goal.priority as 1 | 2 | 3]}{goal.status === "completed" ? ` · ${g.completed}` : ""}</span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={width}>
        <div className={`h-full ${goal.status === "completed" ? "bg-success" : "bg-accent"}`} style={{ width: `${width}%` }} />
      </div>
      <p className="tabular" data-testid="goal-progress">{fill(g.progress, { saved: goal.saved, target: goal.target, currency: goal.currency, percent: goal.percent, remaining: goal.remaining })}</p>
      {goal.kind === "emergency" && goal.essentialMonthly && <p className="text-xs text-muted">{fill(g.emergencyNote, { months: goal.emergencyMonths ?? 0, amount: goal.essentialMonthly })}</p>}
      {goal.requiredMonthly && goal.status === "active" && (
        <p className="text-xs text-muted" data-testid="goal-required">{fill(g.required, { monthly: goal.requiredMonthly, weekly: goal.requiredWeekly ?? "", currency: goal.currency, date: goal.dueDate ?? "", months: goal.monthsLeft ?? 0 })}</p>
      )}
      {canManage && goal.status !== "archived" && (
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="btn-secondary min-h-9 px-3 text-xs" onClick={() => setMode("contribute")} data-testid="goal-contribute">{g.contribute}</button>
          <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => setMode("withdraw")} data-testid="goal-withdraw">{g.withdraw}</button>
          <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => setMode("scenario")} data-testid="goal-scenario">{g.scenario}</button>
          <button type="button" className="btn-ghost min-h-9 px-2 text-xs text-muted" onClick={() => run(async () => { await api(`/workspaces/${workspaceId}/goals/${goal.id}`, { method: "PATCH", body: { action: "archive" } }); router.refresh(); })} data-testid="goal-archive">{g.archive}</button>
        </div>
      )}
      {(mode === "contribute" || mode === "withdraw") && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          await api(`/workspaces/${workspaceId}/goals/${goal.id}/moves`, { method: "POST", body: { action: mode, amount, date: today, fromAccountId: mode === "contribute" && from ? from : null } });
          setMode("none"); setAmount(""); setFrom(""); router.refresh();
        }); }}>
          <label><span className="field-label">{fill(g.amount, { currency: goal.currency })}</span>
            <input className="field-input min-h-9 tabular text-start" dir="ltr" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="goal-move-amount" />
          </label>
          {mode === "contribute" && goal.linkedAccountId && (
            <label><span className="field-label">{g.moveFrom}</span>
              <select className="field-input min-h-9 appearance-auto" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="goal-move-from">
                <option value="">{g.earmarkOnly}</option>
                {accounts.filter((a) => a.id !== goal.linkedAccountId && a.currency === goal.currency).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
          )}
          <button type="submit" className="btn-primary min-h-9" data-testid="goal-move-save">{mode === "contribute" ? g.contribute : g.withdraw}</button>
        </form>
      )}
      {mode === "scenario" && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          const r = await api<{ projectedDate: string | null }>(`/workspaces/${workspaceId}/goals/${goal.id}/scenario`, { method: "POST", body: { monthly } });
          setResult(r.projectedDate ? fill(g.projected, { date: r.projectedDate }) : null);
        }); }}>
          <label><span className="field-label">{fill(g.ifMonthly, { currency: goal.currency })}</span>
            <input className="field-input min-h-9 tabular text-start" dir="ltr" inputMode="decimal" required value={monthly} onChange={(e) => setMonthly(e.target.value)} data-testid="goal-scenario-monthly" />
          </label>
          <button type="submit" className="btn-secondary min-h-9" data-testid="goal-scenario-run">{g.calculate}</button>
          {result && <span className="text-xs" data-testid="goal-scenario-result">{result} · {g.scenarioNote}</span>}
        </form>
      )}
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
      {children}
    </li>
  );
}

export function FundingHelper({ t, workspaceId, currency, today }: { t: P5; workspaceId: string; currency: string; today: string }) {
  const router = useRouter();
  const g = t.goals;
  const [amount, setAmount] = useState("");
  const [plan, setPlan] = useState<{ goalId: string; name: string; amount: string }[] | null>(null);
  const [unassigned, setUnassigned] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="card space-y-2 p-4 text-sm" data-testid="goal-funding">
      <h2 className="font-semibold">{g.fundingTitle}</h2>
      <p className="text-xs text-muted">{g.fundingHint}</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={async (e) => {
        e.preventDefault(); setError(null);
        try { const r = await api<{ plan: typeof plan; unassigned: string }>(`/workspaces/${workspaceId}/goals/funding`, { method: "POST", body: { amount, currency } }); setPlan(r.plan); setUnassigned(r.unassigned); } catch (err) { setError(errText(t, err)); }
      }}>
        <input className="field-input min-h-9 tabular text-start" dir="ltr" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} aria-label={fill(g.amount, { currency })} data-testid="funding-amount" />
        <button type="submit" className="btn-secondary min-h-9" data-testid="funding-suggest">{g.suggest}</button>
      </form>
      {plan && (
        <div className="space-y-1" data-testid="funding-plan">
          {plan.length === 0 ? <p className="text-muted">{g.nothingToFund}</p> : plan.map((p) => <p key={p.goalId} className="tabular">{p.name}: {p.amount} {currency}</p>)}
          {unassigned !== "0.00" && unassigned && <p className="text-xs text-muted">{fill(g.unassigned, { amount: unassigned, currency })}</p>}
          {plan.length > 0 && (
            <button type="button" className="btn-primary min-h-9" data-testid="funding-apply" onClick={async () => {
              try { await api(`/workspaces/${workspaceId}/goals/funding`, { method: "PUT", body: { date: today, plan: plan.map(({ goalId, amount: a }) => ({ goalId, amount: a })) } }); setPlan(null); setAmount(""); router.refresh(); } catch (err) { setError(errText(t, err)); }
            }}>{g.apply}</button>
          )}
        </div>
      )}
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
    </section>
  );
}
