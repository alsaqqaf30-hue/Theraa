"use client";

import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type Balance = { id: string; type: "loan" | "card"; name: string; balance: string; annualRate: string; rateSource: "record" | "entered" | "missing"; minimum: string; minimumBasis: string };
type Plan = { strategy: "avalanche" | "snowball"; months: number; payoffDate: string; totalInterest: string; order: { id: string; name: string; month: number; payoffDate: string }[] };
type Result = { status: "ok" | "no_debts"; currency: string; startingBalances: Balance[]; missingRates: { id: string; name: string }[]; excluded: { id: string; name: string; currency: string }[]; assumptions: string[]; plans: Plan[]; summaryAr?: string };
const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));

/** M10-F13: compare payoff strategies; rates can be entered per debt and are sent with the request only (nothing is saved). */
export function DebtGuidance({ t, workspaceId }: { t: P5; workspaceId: string }) {
  const A = t.advice;
  const [budget, setBudget] = useState("");
  const [rates, setRates] = useState<Record<string, string>>({});
  const [res, setRes] = useState<Result | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async () => {
    setMsg(null);
    try {
      const clean = Object.fromEntries(Object.entries(rates).filter(([, v]) => v.trim() !== ""));
      setRes(await api(`/workspaces/${workspaceId}/coaching/debts`, { method: "POST", body: { monthlyBudget: budget, rates: clean } }));
    } catch (err) {
      setRes(null);
      setMsg(err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);
    }
  };
  return (
    <section className="card space-y-3 p-4" data-testid="debt-guidance">
      <h2 className="font-semibold">{A.debts}</h2>
      <p className="text-xs text-muted">{A.debtsHint}</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <label className="text-sm">{A.budget}
          <input className="input w-full" inputMode="decimal" required value={budget} onChange={(e) => setBudget(e.target.value)} data-testid="debt-budget" />
        </label>
        <button className="btn-primary" type="submit" data-testid="debt-submit">{A.compare}</button>
      </form>
      {msg && <p className="text-sm text-danger" role="alert" data-testid="debt-msg">{msg}</p>}
      {res && res.status === "no_debts" && <p className="text-sm text-muted">{A.noDebts}</p>}
      {res && res.status === "ok" && (
        <div className="space-y-3">
          <ul className="divide-y divide-border text-sm">
            {res.startingBalances.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="debt-row" data-missing={d.rateSource === "missing"}>
                <span>{d.name} · <span dir="ltr" className="tabular">{d.balance}</span> · {A.minimum} <span dir="ltr" className="tabular">{d.minimum}</span> <span className="text-xs text-muted">({d.minimumBasis})</span></span>
                <label className="flex items-center gap-1 text-xs">
                  {d.rateSource === "missing" && <span className="chip bg-danger-soft text-danger">{A.missing}</span>}
                  {A.rate}
                  <input className="input w-20" inputMode="decimal" value={rates[d.id] ?? (d.rateSource === "missing" ? "" : d.annualRate)} onChange={(e) => setRates({ ...rates, [d.id]: e.target.value })} data-testid="debt-rate" />
                </label>
              </li>
            ))}
          </ul>
          {res.missingRates.length > 0 && <p className="text-sm text-danger" data-testid="debt-missing">{A.missingNote}</p>}
          {res.summaryAr && <p className="text-sm" data-testid="debt-summary">{res.summaryAr}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            {res.plans.map((p) => (
              <div key={p.strategy} className="rounded border border-border p-3 text-sm" data-testid={`debt-${p.strategy}`}>
                <h3 className="font-semibold">{p.strategy === "avalanche" ? A.avalanche : A.snowball}</h3>
                <p>{fill(A.planLine, { date: p.payoffDate, months: p.months, interest: p.totalInterest, currency: res.currency })}</p>
                <ol className="list-decimal ps-5">{p.order.map((o) => <li key={o.id}>{o.name}: {o.payoffDate}</li>)}</ol>
              </div>
            ))}
          </div>
          {res.excluded.length > 0 && <p className="text-xs text-muted">{A.excluded}: {res.excluded.map((e) => `${e.name} (${e.currency})`).join("، ")}</p>}
          <div className="text-xs text-muted">
            <strong>{A.assumptions}:</strong>
            <ul className="list-disc ps-5">{res.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
          </div>
        </div>
      )}
    </section>
  );
}

/** M25-F24: builds the safe diagnostics bundle on demand and copies it. */
export function DiagnosticsBundle({ t }: { t: P5 }) {
  const S = t.support;
  const [text, setText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <section className="card space-y-3 p-4" data-testid="diagnostics">
      <h2 className="font-semibold">{S.diagnostics}</h2>
      <p className="text-xs text-muted">{S.diagnosticsHint}</p>
      <div className="flex gap-2">
        <button
          type="button"
          className="btn-secondary"
          data-testid="diag-build"
          onClick={async () => {
            setMsg(null);
            try {
              setText(JSON.stringify(await api("/me/support/diagnostics"), null, 2));
            } catch (err) {
              setMsg(err instanceof ApiClientError ? err.message : t.drafts.failed);
            }
          }}
        >
          {S.build}
        </button>
        {text && (
          <button type="button" className="btn-secondary" data-testid="diag-copy" onClick={async () => { await navigator.clipboard?.writeText(text).catch(() => undefined); setCopied(true); }}>
            {copied ? S.copied : S.copy}
          </button>
        )}
      </div>
      {msg && <p className="text-sm text-danger" role="alert">{msg}</p>}
      {text && <pre className="max-h-80 overflow-auto rounded bg-surface-2 p-3 text-xs" dir="ltr" data-testid="diag-text">{text}</pre>}
    </section>
  );
}
