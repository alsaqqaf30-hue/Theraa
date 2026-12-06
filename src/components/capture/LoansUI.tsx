"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type Account = { id: string; name: string; currency: string };
export type ClientInstallment = { no: number; dueDate: string; principal: string; interest: string; payment: string; state: "paid" | "overdue" | "due_today" | "upcoming"; paidOn: string | null };
export type ClientHistory = { id: string; kind: "start" | "installment" | "extra" | "writeoff"; date: string; installmentNo: number | null; principal: string; interest: string; balanceAfter: string; note: string | null };
export type ClientLoan = {
  id: string; direction: "borrowed" | "lent"; counterparty: string; currency: string; principal: string; outstanding: string; annualRate: string; termMonths: number;
  state: "active" | "settled" | "written_off"; risk: "none" | "late" | "late_30" | "late_90"; overdueCount: number; reminders: boolean; cashAccountId: string | null;
  nextDue: { no: number; dueDate: string; payment: string } | null; interestPaid: string; writtenOff: string; installments: ClientInstallment[]; history: ClientHistory[];
};
const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);
const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));

export function LoanForm({ t, workspaceId, baseCurrency, accounts, today }: { t: P5; workspaceId: string; baseCurrency: string; accounts: Account[]; today: string }) {
  const router = useRouter();
  const L = t.loans;
  const blank = { direction: "borrowed" as "borrowed" | "lent", counterparty: "", amount: "", annualRate: "0", termMonths: "12", startDate: today, firstDueDate: "", cashAccountId: accounts[0]?.id ?? "", notes: "" };
  const [v, setV] = useState(blank);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  return (
    <form
      className="card grid gap-3 p-4 sm:grid-cols-3"
      data-testid="loan-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        try {
          await api(`/workspaces/${workspaceId}/loans`, {
            method: "POST",
            body: {
              direction: v.direction, counterparty: v.counterparty, amount: v.amount, currency: baseCurrency, annualRate: v.annualRate || "0", termMonths: Number(v.termMonths),
              startDate: v.startDate, firstDueDate: v.firstDueDate || null, cashAccountId: v.cashAccountId || null, notes: v.notes || null,
            },
          });
          setV(blank);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        }
      }}
    >
      <h2 className="font-semibold sm:col-span-3">{L.add}</h2>
      <label className="text-sm">
        <select className="input w-full" value={v.direction} onChange={(e) => set({ direction: e.target.value as "borrowed" | "lent" })} data-testid="loan-direction">
          <option value="borrowed">{L.borrowed}</option>
          <option value="lent">{L.lent}</option>
        </select>
      </label>
      <label className="text-sm">{v.direction === "borrowed" ? L.counterpartyBorrowed : L.counterpartyLent}
        <input className="input w-full" required maxLength={120} value={v.counterparty} onChange={(e) => set({ counterparty: e.target.value })} data-testid="loan-counterparty" />
      </label>
      <label className="text-sm">{L.amount} ({baseCurrency})
        <input className="input w-full" required inputMode="decimal" value={v.amount} onChange={(e) => set({ amount: e.target.value })} data-testid="loan-amount" />
      </label>
      <label className="text-sm">{L.rate}
        <input className="input w-full" inputMode="decimal" value={v.annualRate} onChange={(e) => set({ annualRate: e.target.value })} data-testid="loan-rate" />
      </label>
      <label className="text-sm">{L.term}
        <input className="input w-full" type="number" min={1} max={600} required value={v.termMonths} onChange={(e) => set({ termMonths: e.target.value })} data-testid="loan-term" />
      </label>
      <label className="text-sm">{L.start}
        <input className="input w-full" type="date" required value={v.startDate} onChange={(e) => set({ startDate: e.target.value })} />
      </label>
      <label className="text-sm">{L.firstDue}
        <input className="input w-full" type="date" value={v.firstDueDate} onChange={(e) => set({ firstDueDate: e.target.value })} data-testid="loan-first-due" />
      </label>
      <label className="text-sm">{L.account}
        <select className="input w-full" value={v.cashAccountId} onChange={(e) => set({ cashAccountId: e.target.value })} data-testid="loan-account">
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          <option value="">{L.existing}</option>
        </select>
      </label>
      <label className="text-sm">{L.notes}
        <input className="input w-full" maxLength={500} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />
      </label>
      <div className="sm:col-span-3 flex items-center gap-3">
        <button className="btn-primary" type="submit" data-testid="loan-submit">{L.add}</button>
        {msg && <span className="text-sm text-danger" role="alert">{msg}</span>}
      </div>
    </form>
  );
}

export function LoanCard({ t, workspaceId, loan, accounts, canPost, canManage, today }: { t: P5; workspaceId: string; loan: ClientLoan; accounts: Account[]; canPost: boolean; canManage: boolean; today: string }) {
  const router = useRouter();
  const L = t.loans;
  const [msg, setMsg] = useState<string | null>(null);
  const [extra, setExtra] = useState("");
  const [account, setAccount] = useState(loan.cashAccountId ?? accounts[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const act = async (body: Record<string, unknown>) => {
    setMsg(null);
    try {
      await api(`/workspaces/${workspaceId}/loans/${loan.id}`, { method: "POST", body });
      router.refresh();
    } catch (err) {
      setMsg(errText(t, err));
    }
  };
  const active = loan.state === "active";
  return (
    <li className="card space-y-3 p-4" data-testid="loan-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">
          {loan.direction === "borrowed" ? L.borrowed : L.lent}: {loan.counterparty}
        </h3>
        <span className="text-xs text-muted" data-testid="loan-state">{L.states[loan.state]}</span>
      </div>
      <p className="text-sm">
        {L.outstanding}: <strong data-testid="loan-outstanding">{loan.outstanding}</strong> {loan.currency} · {L.principal} {loan.principal} · {loan.annualRate}% · {L.term} {loan.termMonths}
      </p>
      <p className="text-xs text-muted">{L.interestPaid}: {loan.interestPaid} · {L.writtenOff}: {loan.writtenOff}</p>
      {loan.risk !== "none" && (
        <p className="text-sm text-danger" role="status" data-testid="loan-risk">
          {L.risk[loan.risk]} ({loan.overdueCount}) <span className="text-xs text-muted">{L.riskNote}</span>
        </p>
      )}
      {loan.nextDue && <p className="text-sm" data-testid="loan-next">{fill(L.nextDue, { amount: loan.nextDue.payment, currency: loan.currency, date: loan.nextDue.dueDate })}</p>}

      {active && canPost && (
        <div className="flex flex-wrap items-end gap-2">
          <select className="input" value={account} onChange={(e) => setAccount(e.target.value)} aria-label={L.account}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {loan.nextDue && (
            <button className="btn-primary" type="button" data-testid="loan-pay-next" onClick={() => act({ action: "pay", date: today, installmentNo: loan.nextDue!.no, cashAccountId: account || null })}>
              {L.payNext}
            </button>
          )}
          <input className="input w-28" inputMode="decimal" placeholder={L.extra} aria-label={L.extra} value={extra} onChange={(e) => setExtra(e.target.value)} data-testid="loan-extra" />
          <button className="btn-secondary" type="button" disabled={!extra} onClick={() => act({ action: "pay", date: today, amount: extra, cashAccountId: account || null }).then(() => setExtra(""))}>
            {L.pay}
          </button>
        </div>
      )}
      {active && canManage && canPost && (
        <div className="flex flex-wrap items-end gap-2">
          <input className="input" placeholder={L.reason} aria-label={L.reason} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn-secondary" type="button" disabled={reason.trim().length < 3} onClick={() => act({ action: "writeoff", date: today, reason })} data-testid="loan-writeoff">
            {loan.direction === "lent" ? L.writeoffLent : L.writeoffBorrowed}
          </button>
        </div>
      )}
      {canManage && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={loan.reminders} onChange={(e) => act({ action: "reminders", enabled: e.target.checked })} /> {L.reminders}
        </label>
      )}
      {msg && <p className="text-sm text-danger" role="alert">{msg}</p>}

      <details>
        <summary className="cursor-pointer text-sm">{L.schedule}</summary>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="loan-schedule">
            <thead><tr><th>{L.cols.no}</th><th>{L.cols.due}</th><th>{L.cols.principal}</th><th>{L.cols.interest}</th><th>{L.cols.payment}</th><th>{L.cols.state}</th></tr></thead>
            <tbody>
              {loan.installments.map((i) => (
                <tr key={i.no} data-state={i.state}>
                  <td>{i.no}</td><td>{i.dueDate}</td><td>{i.principal}</td><td>{i.interest}</td><td>{i.payment}</td>
                  <td className={i.state === "overdue" ? "text-danger" : ""}>{L.instStates[i.state]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <details>
        <summary className="cursor-pointer text-sm">{L.history}</summary>
        <table className="w-full text-sm" data-testid="loan-history">
          <thead><tr><th>{L.cols.date}</th><th></th><th>{L.cols.principal}</th><th>{L.cols.interest}</th><th>{L.cols.balance}</th></tr></thead>
          <tbody>
            {loan.history.map((h) => (
              <tr key={h.id}>
                <td>{h.date}</td><td>{L.kinds[h.kind]}{h.installmentNo ? ` ${h.installmentNo}` : ""}{h.note ? ` · ${h.note}` : ""}</td><td>{h.principal}</td><td>{h.interest}</td><td>{h.balanceAfter}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </li>
  );
}

type Plan = { strategy: "snowball" | "avalanche"; months: number; payoffDate: string; totalInterest: string; order: { loanId: string; counterparty: string; payoffDate: string }[] };

export function PayoffCompare({ t, workspaceId }: { t: P5; workspaceId: string }) {
  const L = t.loans;
  const [budget, setBudget] = useState("");
  const [res, setRes] = useState<{ currency: string; assumptions: string[]; plans: Plan[] } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <section className="card space-y-3 p-4" data-testid="payoff">
      <h2 className="font-semibold">{L.payoffTitle}</h2>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setMsg(null);
          try {
            setRes(await api(`/workspaces/${workspaceId}/loans/payoff`, { method: "POST", body: { monthlyBudget: budget } }));
          } catch (err) {
            setRes(null);
            setMsg(errText(t, err));
          }
        }}
      >
        <label className="text-sm">{L.payoffBudget}
          <input className="input w-full" inputMode="decimal" required value={budget} onChange={(e) => setBudget(e.target.value)} data-testid="payoff-budget" />
        </label>
        <button className="btn-primary" type="submit" data-testid="payoff-submit">{L.compare}</button>
      </form>
      {msg && <p className="text-sm text-danger" role="alert">{msg}</p>}
      {res && (
        <div className="grid gap-3 sm:grid-cols-2">
          {res.plans.map((p) => (
            <div key={p.strategy} className="rounded border p-3 text-sm" data-testid={`payoff-${p.strategy}`}>
              <h3 className="font-semibold">{p.strategy === "snowball" ? L.snowball : L.avalanche}</h3>
              <p>{fill(L.payoffLine, { date: p.payoffDate, months: p.months, interest: p.totalInterest, currency: res.currency })}</p>
              <ol className="list-decimal ps-5">
                {p.order.map((o) => <li key={o.loanId}>{o.counterparty}: {o.payoffDate}</li>)}
              </ol>
            </div>
          ))}
          <div className="text-xs text-muted sm:col-span-2">
            <strong>{L.assumptions}:</strong>
            <ul className="list-disc ps-5">{res.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
          </div>
        </div>
      )}
    </section>
  );
}
