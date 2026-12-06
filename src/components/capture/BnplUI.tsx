"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type Option = { id: string; name: string };
export type ClientPlan = {
  id: string; provider: string; merchant: string; purchaseDate: string; currency: string; price: string; downPayment: string; financed: string; fees: string;
  outstanding: string; lateFees: string; state: "active" | "paid_off" | "settled_early"; categoryNameAr: string | null; cashAccountId: string | null;
  installments: { no: number; dueDate: string; amount: string; fee: string; state: "paid" | "settled" | "overdue" | "due_today" | "upcoming" }[];
  nextDue: { no: number; dueDate: string; total: string } | null;
};
const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);

/** "2027-01-15 150 5" lines → schedule rows. */
function parseSchedule(text: string) {
  return text
    .split(/\n+/)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 2 && p[0])
    .map(([dueDate, amount, fee]) => ({ dueDate, amount, fee: fee || null }));
}

export function PlanForm({ t, workspaceId, baseCurrency, accounts, categories, today }: { t: P5; workspaceId: string; baseCurrency: string; accounts: Option[]; categories: Option[]; today: string }) {
  const router = useRouter();
  const B = t.bnpl;
  const blank = { provider: "", merchant: "", purchaseDate: today, price: "", downPayment: "", categoryId: categories[0]?.id ?? "", cashAccountId: accounts[0]?.id ?? "", count: "4", firstDueDate: "", fee: "", custom: "" };
  const [v, setV] = useState(blank);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  return (
    <form
      className="card grid gap-3 p-4 sm:grid-cols-3"
      data-testid="bnpl-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        const schedule = v.custom.trim() ? parseSchedule(v.custom) : null;
        try {
          await api(`/workspaces/${workspaceId}/installments`, {
            method: "POST",
            body: {
              provider: v.provider, merchant: v.merchant, purchaseDate: v.purchaseDate, price: v.price, downPayment: v.downPayment || null, currency: baseCurrency,
              categoryId: v.categoryId, cashAccountId: v.cashAccountId || null, count: schedule ? null : Number(v.count), firstDueDate: v.firstDueDate || null,
              feePerInstallment: schedule ? null : v.fee || null, schedule,
            },
          });
          setV(blank);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        }
      }}
    >
      <h2 className="font-semibold sm:col-span-3">{B.add}</h2>
      <label className="text-sm">{B.provider}
        <input className="input w-full" required maxLength={80} value={v.provider} onChange={(e) => set({ provider: e.target.value })} data-testid="bnpl-provider" />
      </label>
      <label className="text-sm">{B.merchant}
        <input className="input w-full" required maxLength={120} value={v.merchant} onChange={(e) => set({ merchant: e.target.value })} data-testid="bnpl-merchant" />
      </label>
      <label className="text-sm">{B.price} ({baseCurrency})
        <input className="input w-full" required inputMode="decimal" value={v.price} onChange={(e) => set({ price: e.target.value })} data-testid="bnpl-price" />
      </label>
      <label className="text-sm">{B.purchaseDate}
        <input className="input w-full" type="date" required value={v.purchaseDate} onChange={(e) => set({ purchaseDate: e.target.value })} />
      </label>
      <label className="text-sm">{B.downPayment}
        <input className="input w-full" inputMode="decimal" value={v.downPayment} onChange={(e) => set({ downPayment: e.target.value })} data-testid="bnpl-down" />
      </label>
      <label className="text-sm">{B.category}
        <select className="input w-full" value={v.categoryId} onChange={(e) => set({ categoryId: e.target.value })} data-testid="bnpl-category">
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="text-sm">{B.account}
        <select className="input w-full" value={v.cashAccountId} onChange={(e) => set({ cashAccountId: e.target.value })}>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <label className="text-sm">{B.count}
        <input className="input w-full" type="number" min={1} max={60} value={v.count} onChange={(e) => set({ count: e.target.value })} data-testid="bnpl-count" />
      </label>
      <label className="text-sm">{B.firstDue}
        <input className="input w-full" type="date" value={v.firstDueDate} onChange={(e) => set({ firstDueDate: e.target.value })} />
      </label>
      <label className="text-sm">{B.fee}
        <input className="input w-full" inputMode="decimal" value={v.fee} onChange={(e) => set({ fee: e.target.value })} />
      </label>
      <label className="text-sm sm:col-span-2">{B.custom}
        <textarea className="input w-full" rows={3} placeholder={B.customHint} value={v.custom} onChange={(e) => set({ custom: e.target.value })} data-testid="bnpl-custom" dir="ltr" />
      </label>
      <div className="sm:col-span-3 flex items-center gap-3">
        <button className="btn-primary" type="submit" data-testid="bnpl-submit">{B.add}</button>
        {msg && <span className="text-sm text-danger" role="alert">{msg}</span>}
      </div>
    </form>
  );
}

export function PlanCard({ t, workspaceId, plan, accounts, canPost, today }: { t: P5; workspaceId: string; plan: ClientPlan; accounts: Option[]; canPost: boolean; today: string }) {
  const router = useRouter();
  const B = t.bnpl;
  const [msg, setMsg] = useState<string | null>(null);
  const [account, setAccount] = useState(plan.cashAccountId ?? accounts[0]?.id ?? "");
  const [fee, setFee] = useState("");
  const [moveNo, setMoveNo] = useState("");
  const [moveDate, setMoveDate] = useState("");
  const [settleAmount, setSettleAmount] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const act = async (body: Record<string, unknown>) => {
    setMsg(null);
    try {
      await api(`/workspaces/${workspaceId}/installments/${plan.id}`, { method: "POST", body });
      router.refresh();
      return true;
    } catch (err) {
      setMsg(errText(t, err));
      return false;
    }
  };
  const active = plan.state === "active";
  return (
    <li className="card space-y-3 p-4" data-testid="bnpl-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{plan.provider}: {plan.merchant}</h3>
        <span className="text-xs text-muted" data-testid="bnpl-state">{B.states[plan.state]}</span>
      </div>
      <p className="text-sm">
        {B.outstanding}: <strong data-testid="bnpl-outstanding">{plan.outstanding}</strong> {plan.currency} · {B.price} {plan.price} · {B.financed} {plan.financed}
      </p>
      <p className="text-xs text-muted">{plan.purchaseDate} · {plan.categoryNameAr} · {B.fees} {plan.fees} · {B.lateFees} {plan.lateFees}</p>
      {active && canPost && (
        <div className="flex flex-wrap items-end gap-2">
          <select className="input" value={account} onChange={(e) => setAccount(e.target.value)} aria-label={B.account}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {plan.nextDue && (
            <button className="btn-primary" type="button" data-testid="bnpl-pay-next" onClick={() => act({ action: "pay", no: plan.nextDue!.no, date: today, cashAccountId: account || null })}>
              {B.payNext.replace("{no}", String(plan.nextDue.no))} ({plan.nextDue.total})
            </button>
          )}
        </div>
      )}
      {active && canPost && (
        <details>
          <summary className="cursor-pointer text-sm">{B.lateFee} · {B.move} · {B.settle}</summary>
          <div className="mt-2 space-y-2">
            <div className="flex flex-wrap items-end gap-2">
              <input className="input w-28" inputMode="decimal" placeholder={B.lateFee} aria-label={B.lateFee} value={fee} onChange={(e) => setFee(e.target.value)} data-testid="bnpl-fee" />
              <button className="btn-secondary" type="button" disabled={!fee} data-testid="bnpl-fee-save" onClick={async () => (await act({ action: "late_fee", date: today, amount: fee, cashAccountId: account || null })) && setFee("")}>{B.recordFee}</button>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <select className="input" value={moveNo} onChange={(e) => setMoveNo(e.target.value)} aria-label={B.move}>
                <option value="">{B.move}</option>
                {plan.installments.filter((i) => i.state !== "paid" && i.state !== "settled").map((i) => <option key={i.no} value={i.no}>{B.installmentNo.replace("{no}", String(i.no))} · {i.dueDate}</option>)}
              </select>
              <input className="input" type="date" value={moveDate} onChange={(e) => setMoveDate(e.target.value)} aria-label={B.cols.due} />
              <button className="btn-secondary" type="button" disabled={!moveNo || !moveDate} onClick={() => act({ action: "move", no: Number(moveNo), dueDate: moveDate })}>{B.move}</button>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <input className="input w-40" inputMode="decimal" placeholder={B.settleAmount} aria-label={B.settleAmount} value={settleAmount} onChange={(e) => setSettleAmount(e.target.value)} />
              <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} data-testid="bnpl-confirm" /> {B.confirm}</label>
              <button className="btn-secondary" type="button" disabled={!confirmed} data-testid="bnpl-settle" onClick={() => act({ action: "settle", date: today, amount: settleAmount || null, providerConfirmed: confirmed, cashAccountId: account || null })}>{B.settle}</button>
            </div>
          </div>
        </details>
      )}
      {msg && <p className="text-sm text-danger" role="alert">{msg}</p>}
      <details>
        <summary className="cursor-pointer text-sm">{B.schedule}</summary>
        <table className="w-full text-sm" data-testid="bnpl-schedule">
          <thead><tr><th>{B.cols.no}</th><th>{B.cols.due}</th><th>{B.cols.amount}</th><th>{B.cols.fee}</th><th>{B.cols.state}</th></tr></thead>
          <tbody>
            {plan.installments.map((i) => (
              <tr key={i.no} data-state={i.state}>
                <td>{i.no}</td><td>{i.dueDate}</td><td>{i.amount}</td><td>{i.fee}</td>
                <td className={i.state === "overdue" ? "text-danger" : ""}>{B.instStates[i.state]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </li>
  );
}
