"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type Option = { id: string; name: string };
export type ClientDoc = {
  id: string; kind: "invoice" | "bill"; number: string; partyName: string; issueDate: string; dueDate: string; currency: string; status: string;
  state: "draft" | "submitted" | "rejected" | "void" | "open" | "partially_paid" | "paid" | "overdue";
  total: string; paid: string; credited: string; writtenOff: string; outstanding: string; daysOverdue: number; expectedDate: string | null; confidence: "high" | "medium" | "low";
};
const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);

export function PartyForm({ t, workspaceId }: { t: P5; workspaceId: string }) {
  const router = useRouter();
  const B = t.business;
  const blank = { kind: "client", name: "", email: "", terms: "30" };
  const [v, setV] = useState(blank);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <form
      className="card grid gap-3 p-4 sm:grid-cols-4"
      data-testid="biz-party-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        try {
          await api(`/workspaces/${workspaceId}/business/parties`, { method: "POST", body: { kind: v.kind, name: v.name, email: v.email || null, paymentTermsDays: Number(v.terms) } });
          setV(blank);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        }
      }}
    >
      <h2 className="font-semibold sm:col-span-4">{B.addParty}</h2>
      <select className="input" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })} data-testid="biz-party-kind">
        <option value="client">{B.client}</option>
        <option value="supplier">{B.supplier}</option>
      </select>
      <input className="input" required maxLength={120} placeholder={B.name} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} data-testid="biz-party-name" />
      <input className="input" type="email" placeholder={B.email} value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />
      <label className="text-sm">{B.terms}
        <input className="input w-full" type="number" min={0} max={365} value={v.terms} onChange={(e) => setV({ ...v, terms: e.target.value })} />
      </label>
      <button className="btn-primary sm:col-span-4" type="submit" data-testid="biz-party-save">{B.addParty}</button>
      {msg && <p className="text-sm text-danger sm:col-span-4" role="alert">{msg}</p>}
    </form>
  );
}

export function DocForm({ t, workspaceId, kind, baseCurrency, parties, clients, categories, today, nextNumber }: {
  t: P5; workspaceId: string; kind: "invoice" | "bill"; baseCurrency: string; parties: Option[]; clients: Option[]; categories: Option[]; today: string; nextNumber: string;
}) {
  const router = useRouter();
  const B = t.business;
  const blank = { partyId: parties[0]?.id ?? "", number: nextNumber, issueDate: today, dueDate: "", description: "", quantity: "1", unitPrice: "", taxRate: "", categoryId: categories[0]?.id ?? "", clientId: "", allowDuplicate: false };
  const [v, setV] = useState(blank);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  const tid = `biz-${kind}`;
  return (
    <form
      className="card grid gap-3 p-4 sm:grid-cols-4"
      data-testid={`${tid}-form`}
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        try {
          await api(`/workspaces/${workspaceId}/business/docs`, {
            method: "POST",
            body: {
              kind, partyId: v.partyId, number: v.number, issueDate: v.issueDate, dueDate: v.dueDate || null, currency: baseCurrency,
              lines: [{ description: v.description, quantity: v.quantity, unitPrice: v.unitPrice, taxRate: v.taxRate || null, categoryId: v.categoryId }],
              clientId: kind === "bill" && v.clientId ? v.clientId : null,
              ...(kind === "bill" && v.allowDuplicate ? { allowDuplicate: true } : {}),
            },
          });
          setV({ ...blank, number: "" });
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        }
      }}
    >
      <h2 className="font-semibold sm:col-span-4">{kind === "invoice" ? B.newInvoice : B.newBill}</h2>
      <label className="text-sm">{kind === "invoice" ? B.client : B.supplier}
        <select className="input w-full" required value={v.partyId} onChange={(e) => set({ partyId: e.target.value })} data-testid={`${tid}-party`}>
          {parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label className="text-sm">{B.number}
        <input className="input w-full" required maxLength={40} value={v.number} onChange={(e) => set({ number: e.target.value })} data-testid={`${tid}-number`} />
      </label>
      <label className="text-sm">{B.issueDate}
        <input className="input w-full" type="date" required value={v.issueDate} onChange={(e) => set({ issueDate: e.target.value })} data-testid={`${tid}-issue`} />
      </label>
      <label className="text-sm">{B.dueDate}
        <input className="input w-full" type="date" value={v.dueDate} onChange={(e) => set({ dueDate: e.target.value })} data-testid={`${tid}-due`} />
      </label>
      <label className="text-sm sm:col-span-2">{B.description}
        <input className="input w-full" required maxLength={200} value={v.description} onChange={(e) => set({ description: e.target.value })} data-testid={`${tid}-desc`} />
      </label>
      <label className="text-sm">{B.quantity}
        <input className="input w-full" required inputMode="decimal" value={v.quantity} onChange={(e) => set({ quantity: e.target.value })} />
      </label>
      <label className="text-sm">{B.unitPrice} ({baseCurrency})
        <input className="input w-full" required inputMode="decimal" value={v.unitPrice} onChange={(e) => set({ unitPrice: e.target.value })} data-testid={`${tid}-price`} />
      </label>
      <label className="text-sm">{B.taxRate}
        <input className="input w-full" inputMode="decimal" value={v.taxRate} onChange={(e) => set({ taxRate: e.target.value })} data-testid={`${tid}-tax`} />
      </label>
      <label className="text-sm">{B.category}
        <select className="input w-full" value={v.categoryId} onChange={(e) => set({ categoryId: e.target.value })}>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      {kind === "bill" && (
        <>
          <label className="text-sm">{B.forClient}
            <select className="input w-full" value={v.clientId} onChange={(e) => set({ clientId: e.target.value })}>
              <option value="">-</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={v.allowDuplicate} onChange={(e) => set({ allowDuplicate: e.target.checked })} /> {B.allowDuplicate}
          </label>
        </>
      )}
      <button className="btn-primary sm:col-span-4" type="submit" disabled={!parties.length} data-testid={`${tid}-save`}>{B.save}</button>
      {msg && <p className="text-sm text-danger sm:col-span-4" role="alert" data-testid={`${tid}-error`}>{msg}</p>}
    </form>
  );
}

export function DocRow({ t, workspaceId, doc, accounts, canPost, canWrite, canWriteOff, today }: {
  t: P5; workspaceId: string; doc: ClientDoc; accounts: Option[]; canPost: boolean; canWrite: boolean; canWriteOff: boolean; today: string;
}) {
  const router = useRouter();
  const B = t.business;
  const [amount, setAmount] = useState(doc.outstanding);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      router.refresh();
    } catch (err) {
      setMsg(errText(t, err));
    } finally {
      setBusy(false);
    }
  };
  const act = (body: Record<string, unknown>) => run(() => api(`/workspaces/${workspaceId}/business/docs/${doc.id}`, { method: "POST", body }));
  const posted = ["open", "partially_paid", "overdue"].includes(doc.state);
  return (
    <li className="card space-y-2 p-3 text-sm" data-testid="biz-doc" data-number={doc.number}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">{doc.number} · {doc.partyName}</span>
        <span className={doc.state === "overdue" ? "text-danger" : "text-muted"} data-testid="biz-doc-state">{B.states[doc.state]}{doc.daysOverdue > 0 ? ` (${doc.daysOverdue})` : ""}</span>
      </div>
      <p>
        {B.total}: {doc.total} · {B.paid}: {doc.paid} · {B.outstanding}: <span data-testid="biz-doc-outstanding">{doc.outstanding}</span> {doc.currency} · {B.dueDate}: {doc.dueDate}
      </p>
      <div className="flex flex-wrap gap-2">
        {doc.kind === "invoice" && doc.status === "draft" && canPost && <button className="btn-secondary" disabled={busy} onClick={() => act({ action: "issue" })} data-testid="biz-issue">{B.issue}</button>}
        {doc.kind === "bill" && (doc.status === "draft" || doc.status === "rejected") && canWrite && <button className="btn-secondary" disabled={busy} onClick={() => act({ action: "submit" })} data-testid="biz-submit">{B.submit}</button>}
        {doc.kind === "bill" && (doc.status === "draft" || doc.status === "submitted") && canPost && <button className="btn-secondary" disabled={busy} onClick={() => act({ action: "approve" })} data-testid="biz-approve">{B.approve}</button>}
        {doc.kind === "bill" && doc.status === "submitted" && canPost && <button className="btn-secondary" disabled={busy || !reason.trim()} onClick={() => act({ action: "reject", reason })}>{B.reject}</button>}
        {["draft", "submitted", "rejected"].includes(doc.status) && canWrite && <button className="btn-secondary" disabled={busy} onClick={() => act({ action: "void" })}>{B.voidDoc}</button>}
        {doc.kind === "invoice" && doc.status === "issued" && <a className="btn-secondary" href={`./business/print/${doc.id}`} target="_blank" rel="noreferrer" data-testid="biz-print">{B.print}</a>}
      </div>
      {posted && canPost && (
        <div className="flex flex-wrap items-end gap-2">
          <label>{B.amount}
            <input className="input w-28" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="biz-amount" />
          </label>
          <label>{B.account}
            <select className="input" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <button className="btn-primary" disabled={busy || !accountId} data-testid="biz-pay"
            onClick={() => run(() => api(`/workspaces/${workspaceId}/business/payments`, { method: "POST", body: { kind: doc.kind, accountId, date: today, allocations: [{ docId: doc.id, amount }] } }))}>
            {doc.kind === "invoice" ? B.receive : B.pay}
          </button>
          <button className="btn-secondary" disabled={busy} onClick={() => act({ action: "credit_note", amount, date: today })} data-testid="biz-credit">{B.credit}</button>
          {doc.kind === "invoice" && canWriteOff && (
            <button className="btn-secondary" disabled={busy || reason.trim().length < 3} onClick={() => act({ action: "write_off", amount, date: today, reason })}>{B.writeOff}</button>
          )}
        </div>
      )}
      {(doc.status === "submitted" || (posted && doc.kind === "invoice" && canWriteOff)) && (
        <input className="input w-full" placeholder={B.reason} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      )}
      {posted && doc.kind === "invoice" && canWrite && (
        <div className="flex flex-wrap items-end gap-2 text-xs">
          <label>{B.forecast}
            <input className="input" type="date" defaultValue={doc.expectedDate ?? ""} onChange={(e) => act({ action: "forecast", expectedDate: e.target.value || null, confidence: doc.confidence })} data-testid="biz-forecast" />
          </label>
          <select className="input" defaultValue={doc.confidence} onChange={(e) => act({ action: "forecast", expectedDate: doc.expectedDate, confidence: e.target.value })}>
            {(["high", "medium", "low"] as const).map((c) => <option key={c} value={c}>{B.confidence[c]}</option>)}
          </select>
        </div>
      )}
      {msg && <p className="text-danger" role="alert" data-testid="biz-doc-error">{msg}</p>}
    </li>
  );
}

export function ApprovalToggle({ t, workspaceId, value }: { t: P5; workspaceId: string; value: boolean }) {
  const router = useRouter();
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" defaultChecked={value} data-testid="biz-approval"
        onChange={async (e) => {
          await api(`/workspaces/${workspaceId}/business/settings`, { method: "PUT", body: { billApprovalRequired: e.target.checked } });
          router.refresh();
        }} />
      {t.business.approvalRequired}
    </label>
  );
}
