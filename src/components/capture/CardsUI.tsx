"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type Option = { id: string; name: string };
export type ClientCard = {
  id: string; name: string; currency: string; issuer: string | null; masked: string | null; limit: string | null; outstanding: string; available: string | null;
  utilization: string | null; currentSpending: string; points: number; cashback: string;
  statement: { closeDate: string; dueDate: string; statementBalance: string; minimumDue: string; paid: string; minimumRemaining: string; fullRemaining: string; status: "paid_full" | "minimum_met" | "due" | "overdue" } | null;
};
const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);
const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));

export function CardForm({ t, workspaceId, baseCurrency }: { t: P5; workspaceId: string; baseCurrency: string }) {
  const router = useRouter();
  const C = t.cards;
  const blank = { name: "", issuer: "", last4: "", limit: "", openingBalance: "", dueDays: "" };
  const [v, setV] = useState(blank);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  return (
    <form
      className="card grid gap-3 p-4 sm:grid-cols-3"
      data-testid="card-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        try {
          await api(`/workspaces/${workspaceId}/cards`, {
            method: "POST",
            body: { name: v.name, currency: baseCurrency, issuer: v.issuer || null, last4: v.last4 || null, limit: v.limit || null, openingBalance: v.openingBalance || null, dueDays: v.dueDays ? Number(v.dueDays) : null },
          });
          setV(blank);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        }
      }}
    >
      <h2 className="font-semibold sm:col-span-3">{C.add}</h2>
      <label className="text-sm">{C.name}<input className="input w-full" required maxLength={80} value={v.name} onChange={(e) => set({ name: e.target.value })} data-testid="card-name" /></label>
      <label className="text-sm">{C.issuer}<input className="input w-full" maxLength={80} value={v.issuer} onChange={(e) => set({ issuer: e.target.value })} /></label>
      <label className="text-sm">{C.last4}<input className="input w-full" inputMode="numeric" maxLength={4} pattern="[0-9]{4}" value={v.last4} onChange={(e) => set({ last4: e.target.value })} data-testid="card-last4" /></label>
      <label className="text-sm">{C.limit} ({baseCurrency})<input className="input w-full" inputMode="decimal" value={v.limit} onChange={(e) => set({ limit: e.target.value })} data-testid="card-limit" /></label>
      <label className="text-sm">{C.opening}<input className="input w-full" inputMode="decimal" value={v.openingBalance} onChange={(e) => set({ openingBalance: e.target.value })} data-testid="card-opening" /></label>
      <label className="text-sm">{C.dueDays}<input className="input w-full" type="number" min={0} max={60} value={v.dueDays} onChange={(e) => set({ dueDays: e.target.value })} /></label>
      <div className="sm:col-span-3 flex items-center gap-3">
        <button className="btn-primary" type="submit" data-testid="card-submit">{C.add}</button>
        {msg && <span className="text-sm text-danger" role="alert">{msg}</span>}
      </div>
    </form>
  );
}

export function CardPanel({ t, workspaceId, card, accounts, categories, canPost, canManage, today }: { t: P5; workspaceId: string; card: ClientCard; accounts: Option[]; categories: Option[]; canPost: boolean; canManage: boolean; today: string }) {
  const router = useRouter();
  const C = t.cards;
  const [msg, setMsg] = useState<string | null>(null);
  const [from, setFrom] = useState(accounts[0]?.id ?? "");
  const [payAmount, setPayAmount] = useState("");
  const [st, setSt] = useState({ closeDate: today, dueDate: "", statementBalance: "", minimumDue: "" });
  const [charge, setCharge] = useState({ kind: "interest", amount: "" });
  const [points, setPoints] = useState("");
  const [cb, setCb] = useState({ amount: "", classification: "income", categoryId: categories[0]?.id ?? "" });
  const act = async (body: Record<string, unknown>) => {
    setMsg(null);
    try {
      await api(`/workspaces/${workspaceId}/cards/${card.id}`, { method: "POST", body });
      router.refresh();
      return true;
    } catch (err) {
      setMsg(errText(t, err));
      return false;
    }
  };
  const s = card.statement;
  return (
    <li className="card space-y-3 p-4" data-testid="card-panel">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{card.name} {card.masked && <span className="text-sm text-muted" dir="ltr">{card.masked}</span>}</h3>
        {card.issuer && <span className="text-xs text-muted">{card.issuer}</span>}
      </div>
      <dl className="grid grid-cols-2 gap-1 text-sm sm:grid-cols-4">
        <div><dt className="text-xs text-muted">{C.outstanding}</dt><dd data-testid="card-outstanding">{card.outstanding}</dd></div>
        <div><dt className="text-xs text-muted">{C.limit}</dt><dd>{card.limit ?? "—"}</dd></div>
        <div><dt className="text-xs text-muted">{C.available}</dt><dd data-testid="card-available">{card.available ?? C.na}</dd></div>
        <div><dt className="text-xs text-muted">{C.utilization}</dt><dd data-testid="card-utilization">{card.utilization === null ? C.na : `${card.utilization}%`}</dd></div>
      </dl>
      {s && (
        <div className="rounded border p-2 text-sm" data-testid="card-statement" data-status={s.status}>
          <p className="font-medium">{fill(C.statementLine, { close: s.closeDate, balance: s.statementBalance, min: s.minimumDue, due: s.dueDate })} · <span className={s.status === "overdue" ? "text-danger" : ""}>{C.statuses[s.status]}</span></p>
          <p>{C.paid}: {s.paid} · {C.minimumRemaining}: <strong data-testid="card-min-remaining">{s.minimumRemaining}</strong> · {C.fullRemaining}: {s.fullRemaining}</p>
          <p className="text-xs text-muted">{C.currentSpending}: {card.currentSpending}</p>
        </div>
      )}
      {canPost && (
        <div className="flex flex-wrap items-end gap-2">
          <select className="input" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={C.pay}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <input className="input w-28" inputMode="decimal" placeholder={C.pay} aria-label={C.pay} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} data-testid="card-pay-amount" />
          <button className="btn-primary" type="button" disabled={!payAmount || !from} data-testid="card-pay" onClick={async () => (await act({ action: "pay", fromAccountId: from, amount: payAmount, date: today })) && setPayAmount("")}>{C.payBtn}</button>
        </div>
      )}
      {msg && <p className="text-sm text-danger" role="alert">{msg}</p>}
      {canManage && (
        <details>
          <summary className="cursor-pointer text-sm">{C.addStatement}</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-4">
            <label className="text-xs">{C.closeDate}<input className="input w-full" type="date" value={st.closeDate} onChange={(e) => setSt({ ...st, closeDate: e.target.value })} data-testid="stmt-close" /></label>
            <label className="text-xs">{C.dueDate}<input className="input w-full" type="date" value={st.dueDate} onChange={(e) => setSt({ ...st, dueDate: e.target.value })} /></label>
            <label className="text-xs">{C.statementBalance}<input className="input w-full" inputMode="decimal" value={st.statementBalance} onChange={(e) => setSt({ ...st, statementBalance: e.target.value })} data-testid="stmt-balance" /></label>
            <label className="text-xs">{C.minimumDue}<input className="input w-full" inputMode="decimal" value={st.minimumDue} onChange={(e) => setSt({ ...st, minimumDue: e.target.value })} data-testid="stmt-min" /></label>
            <button className="btn-secondary sm:col-span-4" type="button" disabled={!st.statementBalance || !st.minimumDue} data-testid="stmt-save" onClick={() => act({ action: "statement", closeDate: st.closeDate, dueDate: st.dueDate || null, statementBalance: st.statementBalance, minimumDue: st.minimumDue })}>{C.save}</button>
          </div>
        </details>
      )}
      {canPost && (
        <details>
          <summary className="cursor-pointer text-sm">{C.charge}</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <select className="input" value={charge.kind} onChange={(e) => setCharge({ ...charge, kind: e.target.value })}>
              {(["interest", "annual_fee", "other_fee"] as const).map((k) => <option key={k} value={k}>{C.chargeKinds[k]}</option>)}
            </select>
            <input className="input w-28" inputMode="decimal" value={charge.amount} onChange={(e) => setCharge({ ...charge, amount: e.target.value })} aria-label={C.charge} />
            <button className="btn-secondary" type="button" disabled={!charge.amount} onClick={async () => (await act({ action: "charge", kind: charge.kind, amount: charge.amount, date: today })) && setCharge({ ...charge, amount: "" })}>{C.record}</button>
          </div>
        </details>
      )}
      <details>
        <summary className="cursor-pointer text-sm">{C.rewards}: {card.points} {C.points} · {C.cashback} {card.cashback}</summary>
        <p className="mt-1 text-xs text-muted">{C.pointsNote}</p>
        {canManage && (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <input className="input w-28" type="number" value={points} onChange={(e) => setPoints(e.target.value)} aria-label={C.addPoints} />
            <button className="btn-secondary" type="button" disabled={!points} onClick={async () => (await act({ action: "points", points: Number(points), date: today })) && setPoints("")}>{C.addPoints}</button>
          </div>
        )}
        {canPost && (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <input className="input w-28" inputMode="decimal" placeholder={C.cashback} aria-label={C.cashback} value={cb.amount} onChange={(e) => setCb({ ...cb, amount: e.target.value })} />
            <select className="input" value={cb.classification} onChange={(e) => setCb({ ...cb, classification: e.target.value })}>
              <option value="income">{C.asIncome}</option>
              <option value="spending_reduction">{C.asReduction}</option>
            </select>
            {cb.classification === "spending_reduction" && (
              <select className="input" value={cb.categoryId} onChange={(e) => setCb({ ...cb, categoryId: e.target.value })}>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
            <button className="btn-secondary" type="button" disabled={!cb.amount} onClick={async () => (await act({ action: "cashback", amount: cb.amount, date: today, classification: cb.classification, categoryId: cb.classification === "income" ? null : cb.categoryId })) && setCb({ ...cb, amount: "" })}>{C.record}</button>
          </div>
        )}
      </details>
    </li>
  );
}
