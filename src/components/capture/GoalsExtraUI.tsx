"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type Option = { id: string; name: string };
export type ClientChallenge = { period: "weekly" | "monthly"; target: string; streak: number; best: number; current: { from: string; saved: string; met: boolean } } | null;
export type ClientGroup = {
  id: string; name: string; members: number; contribution: string; currency: string; myTurn: number; payout: string; claim: string; remainingCommitments: string;
  contributedCount: number; state: "active" | "finished"; expectedReceipt: { date: string; amount: string; received: boolean };
  rounds: { round: number; date: string; contributed: boolean; isMyTurn: boolean; overdue: boolean }[];
};
const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);
const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));

/** Milestones (M18-F09) and a savings challenge with its streak (M18-F12), under a goal card. */
export function GoalExtras({ t, workspaceId, goalId, milestones, reached, challenge, canManage }: { t: P5; workspaceId: string; goalId: string; milestones: number[]; reached: number[]; challenge: ClientChallenge; canManage: boolean }) {
  const router = useRouter();
  const x = t.goalsExtra;
  const [ms, setMs] = useState(milestones.join(", "));
  const [ch, setCh] = useState({ period: challenge?.period ?? "weekly", amount: "" });
  const [msg, setMsg] = useState<string | null>(null);
  const patch = async (body: Record<string, unknown>) => {
    setMsg(null);
    try {
      await api(`/workspaces/${workspaceId}/goals/${goalId}`, { method: "PATCH", body });
      router.refresh();
    } catch (err) {
      setMsg(errText(t, err));
    }
  };
  return (
    <div className="space-y-2 border-t pt-2 text-sm" data-testid="goal-extras">
      <p>
        {x.milestones}: {milestones.length ? milestones.map((m) => <span key={m} className={`chip me-1 ${reached.includes(m) ? "bg-surface-2 text-success" : ""}`}>{m}%</span>) : <span className="text-muted">{x.none}</span>}
      </p>
      {challenge && (
        <p data-testid="goal-streak">
          {fill(x.challengeLine, { target: challenge.target, period: x.periods[challenge.period], streak: challenge.streak, best: challenge.best, saved: challenge.current.saved })}
          {challenge.current.met && <span className="chip bg-surface-2 text-success ms-1">{x.met}</span>}
        </p>
      )}
      {canManage && (
        <details>
          <summary className="cursor-pointer text-xs">{x.edit}</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <input className="input w-40" dir="ltr" placeholder="25, 50, 75" aria-label={x.milestones} value={ms} onChange={(e) => setMs(e.target.value)} data-testid="goal-milestones" />
            <button type="button" className="btn-secondary" data-testid="goal-milestones-save" onClick={() => patch({ action: "milestones", milestones: ms.split(/[,،\s]+/).filter(Boolean).map(Number) })}>{x.save}</button>
          </div>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <select className="input" value={ch.period} onChange={(e) => setCh({ ...ch, period: e.target.value as "weekly" | "monthly" })} aria-label={x.period}>
              <option value="weekly">{x.periods.weekly}</option>
              <option value="monthly">{x.periods.monthly}</option>
            </select>
            <input className="input w-28" inputMode="decimal" placeholder={x.target} aria-label={x.target} value={ch.amount} onChange={(e) => setCh({ ...ch, amount: e.target.value })} data-testid="goal-challenge-amount" />
            <button type="button" className="btn-secondary" disabled={!ch.amount} data-testid="goal-challenge-save" onClick={() => patch({ action: "challenge", period: ch.period, amount: ch.amount })}>{x.startChallenge}</button>
            {challenge && <button type="button" className="btn-secondary" onClick={() => patch({ action: "challenge_off" })}>{x.stop}</button>}
          </div>
          <p className="mt-1 text-xs text-muted">{x.challengeNote}</p>
        </details>
      )}
      {msg && <p className="text-xs text-danger" role="alert">{msg}</p>}
    </div>
  );
}

export function SavingsGroups({ t, workspaceId, groups, accounts, baseCurrency, today, canManage, canPost }: { t: P5; workspaceId: string; groups: ClientGroup[]; accounts: Option[]; baseCurrency: string; today: string; canManage: boolean; canPost: boolean }) {
  const router = useRouter();
  const x = t.goalsExtra;
  const blank = { name: "", members: "5", contribution: "", startDate: today, myTurn: "1", cashAccountId: accounts[0]?.id ?? "" };
  const [v, setV] = useState(blank);
  const [msg, setMsg] = useState<string | null>(null);
  const call = async (path: string, body: Record<string, unknown>) => {
    setMsg(null);
    try {
      await api(path, { method: "POST", body });
      router.refresh();
      return true;
    } catch (err) {
      setMsg(errText(t, err));
      return false;
    }
  };
  return (
    <section className="card space-y-3 p-4" data-testid="jamiya">
      <div>
        <h2 className="font-semibold">{x.groupsTitle}</h2>
        <p className="text-xs text-muted">{x.groupsNote}</p>
      </div>
      {groups.length > 0 && (
        <ul className="space-y-3">
          {groups.map((g) => {
            const next = g.rounds.find((r) => !r.contributed);
            return (
              <li key={g.id} className="rounded border p-3 text-sm" data-testid="jamiya-card">
                <p className="font-medium">{g.name} · {fill(x.groupLine, { members: g.members, amount: g.contribution, currency: g.currency, turn: g.myTurn })}</p>
                <p>{x.expected}: {g.expectedReceipt.amount} {g.currency} · {g.expectedReceipt.date} {g.expectedReceipt.received && <span className="chip bg-surface-2 text-success">{x.received}</span>}</p>
                <p>{x.claim}: <strong data-testid="jamiya-claim">{g.claim}</strong> · {x.remaining}: <span data-testid="jamiya-remaining">{g.remainingCommitments}</span> · {g.contributedCount}/{g.members}</p>
                <ol className="mt-1 flex flex-wrap gap-1 text-xs">
                  {g.rounds.map((r) => (
                    <li key={r.round} className={`chip ${r.contributed ? "bg-surface-2 text-success" : r.overdue ? "text-danger" : ""}`} title={r.date}>{r.round}{r.isMyTurn ? " ★" : ""}</li>
                  ))}
                </ol>
                {canPost && g.state === "active" && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {next && <button type="button" className="btn-primary" data-testid="jamiya-pay" onClick={() => call(`/workspaces/${workspaceId}/savings-groups/${g.id}`, { action: "contribute", round: next.round, date: today })}>{fill(x.payRound, { round: next.round })}</button>}
                    {!g.expectedReceipt.received && <button type="button" className="btn-secondary" data-testid="jamiya-payout" onClick={() => call(`/workspaces/${workspaceId}/savings-groups/${g.id}`, { action: "payout", date: today })}>{x.recordPayout}</button>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canManage && canPost && accounts.length > 0 && (
        <form
          className="grid gap-2 sm:grid-cols-3"
          data-testid="jamiya-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await call(`/workspaces/${workspaceId}/savings-groups`, { name: v.name, members: Number(v.members), contribution: v.contribution, currency: baseCurrency, startDate: v.startDate, myTurn: Number(v.myTurn), cashAccountId: v.cashAccountId })) setV(blank);
          }}
        >
          <label className="text-xs">{x.name}<input className="input w-full" required maxLength={120} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} data-testid="jamiya-name" /></label>
          <label className="text-xs">{x.members}<input className="input w-full" type="number" min={2} max={60} value={v.members} onChange={(e) => setV({ ...v, members: e.target.value })} data-testid="jamiya-members" /></label>
          <label className="text-xs">{x.amount} ({baseCurrency})<input className="input w-full" inputMode="decimal" required value={v.contribution} onChange={(e) => setV({ ...v, contribution: e.target.value })} data-testid="jamiya-amount" /></label>
          <label className="text-xs">{x.start}<input className="input w-full" type="date" value={v.startDate} onChange={(e) => setV({ ...v, startDate: e.target.value })} /></label>
          <label className="text-xs">{x.myTurn}<input className="input w-full" type="number" min={1} max={60} value={v.myTurn} onChange={(e) => setV({ ...v, myTurn: e.target.value })} data-testid="jamiya-turn" /></label>
          <label className="text-xs">{x.account}
            <select className="input w-full" value={v.cashAccountId} onChange={(e) => setV({ ...v, cashAccountId: e.target.value })}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <button type="submit" className="btn-secondary sm:col-span-3" data-testid="jamiya-create">{x.addGroup}</button>
        </form>
      )}
      {msg && <p className="text-xs text-danger" role="alert">{msg}</p>}
    </section>
  );
}
