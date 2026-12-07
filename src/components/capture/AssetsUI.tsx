"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

type Option = { id: string; name: string };
type Kind = "stock" | "fund" | "property" | "vehicle" | "gold" | "business_equity" | "other";
export type ClientAsset = {
  id: string; kind: Kind; name: string; symbol: string | null; currency: string; units: string | null; weightGrams: string | null; purity: string | null; ownershipPercent: string | null;
  closed: boolean; cost: string; value: string; valueBasis: "valuation" | "cost"; valuedOn: string | null; unitPrice: string | null; companyValue: string | null; stale: boolean;
  unrealized: string; realized: string; dividends: string; fees: string; totalReturn: string; returnPercent: string | null; linkedDebt: string | null; netEquity: string | null;
  investmentAccountId: string | null; valuations: { date: string; unitPrice: string | null; value: string | null }[];
};
const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);
const UNIT = (k: Kind) => k === "stock" || k === "fund";
const KINDS: Kind[] = ["stock", "fund", "gold", "property", "vehicle", "business_equity", "other"];

export function AssetForm({ t, workspaceId, baseCurrency, accounts, brokers, loans, today }: { t: P5; workspaceId: string; baseCurrency: string; accounts: Option[]; brokers: Option[]; loans: Option[]; today: string }) {
  const router = useRouter();
  const A = t.assets;
  const blank = { kind: "stock" as Kind, name: "", symbol: "", investmentAccountId: brokers[0]?.id ?? "", linkedLoanId: "", weightGrams: "", purity: "", ownershipPercent: "", cost: "", acquiredOn: today, accountId: "", value: "" };
  const [v, setV] = useState(blank);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  const valueLabel = UNIT(v.kind) ? A.pricePerUnit : v.kind === "gold" ? A.pricePerGram : v.kind === "business_equity" ? A.companyValue : A.valueNow;
  return (
    <form
      className="card grid gap-3 p-4 sm:grid-cols-3"
      data-testid="asset-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        try {
          await api(`/workspaces/${workspaceId}/assets`, {
            method: "POST",
            body: {
              kind: v.kind, name: v.name, symbol: UNIT(v.kind) ? v.symbol || null : null, investmentAccountId: UNIT(v.kind) ? v.investmentAccountId || null : null,
              linkedLoanId: ["property", "vehicle", "other"].includes(v.kind) ? v.linkedLoanId || null : null,
              weightGrams: v.kind === "gold" ? v.weightGrams : null, purity: v.kind === "gold" ? v.purity : null, ownershipPercent: v.kind === "business_equity" ? v.ownershipPercent : null,
              cost: UNIT(v.kind) ? null : v.cost || null, acquiredOn: v.acquiredOn || null, accountId: UNIT(v.kind) ? null : v.accountId || null, value: v.value || null,
            },
          });
          setV(blank);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        }
      }}
    >
      <h2 className="font-semibold sm:col-span-3">{A.add}</h2>
      <select className="input" value={v.kind} onChange={(e) => set({ kind: e.target.value as Kind })} data-testid="asset-kind">
        {KINDS.map((k) => <option key={k} value={k}>{A.kinds[k]}</option>)}
      </select>
      <input className="input" required maxLength={120} placeholder={A.name} value={v.name} onChange={(e) => set({ name: e.target.value })} data-testid="asset-name" />
      {UNIT(v.kind) && (
        <>
          <input className="input" maxLength={20} placeholder={A.symbol} value={v.symbol} onChange={(e) => set({ symbol: e.target.value })} />
          <label className="text-sm">{A.brokerAccount}
            <select className="input w-full" value={v.investmentAccountId} onChange={(e) => set({ investmentAccountId: e.target.value })} data-testid="asset-broker">
              <option value="">-</option>
              {brokers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        </>
      )}
      {v.kind === "gold" && (
        <>
          <input className="input" required inputMode="decimal" placeholder={A.grams} value={v.weightGrams} onChange={(e) => set({ weightGrams: e.target.value })} data-testid="asset-grams" />
          <input className="input" required placeholder={A.purity} value={v.purity} onChange={(e) => set({ purity: e.target.value })} data-testid="asset-purity" />
        </>
      )}
      {v.kind === "business_equity" && (
        <input className="input" required inputMode="decimal" placeholder={A.ownership} value={v.ownershipPercent} onChange={(e) => set({ ownershipPercent: e.target.value })} data-testid="asset-ownership" />
      )}
      {!UNIT(v.kind) && (
        <>
          <label className="text-sm">{A.cost} ({baseCurrency})
            <input className="input w-full" inputMode="decimal" value={v.cost} onChange={(e) => set({ cost: e.target.value })} data-testid="asset-cost" />
          </label>
          <label className="text-sm">{A.paidFrom}
            <select className="input w-full" value={v.accountId} onChange={(e) => set({ accountId: e.target.value })}>
              <option value="">{A.alreadyOwned}</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
        </>
      )}
      {["property", "vehicle", "other"].includes(v.kind) && loans.length > 0 && (
        <label className="text-sm">{A.loan}
          <select className="input w-full" value={v.linkedLoanId} onChange={(e) => set({ linkedLoanId: e.target.value })}>
            <option value="">-</option>
            {loans.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
      )}
      <label className="text-sm">{A.acquiredOn}
        <input className="input w-full" type="date" value={v.acquiredOn} onChange={(e) => set({ acquiredOn: e.target.value })} />
      </label>
      <label className="text-sm">{valueLabel} ({baseCurrency})
        <input className="input w-full" inputMode="decimal" value={v.value} onChange={(e) => set({ value: e.target.value })} data-testid="asset-value" />
      </label>
      <button className="btn-primary sm:col-span-3" type="submit" data-testid="asset-save">{A.create}</button>
      {msg && <p className="text-sm text-danger sm:col-span-3" role="alert">{msg}</p>}
    </form>
  );
}

export function AssetCard({ t, workspaceId, asset, accounts, canPost, today }: { t: P5; workspaceId: string; asset: ClientAsset; accounts: Option[]; canPost: boolean; today: string }) {
  const router = useRouter();
  const A = t.assets;
  const unit = UNIT(asset.kind);
  const [trade, setTrade] = useState({ kind: "buy", units: "", price: "", amount: "", fees: "", accountId: asset.investmentAccountId ?? accounts[0]?.id ?? "" });
  const [val, setVal] = useState({ date: today, value: "" });
  const [msg, setMsg] = useState<string | null>(null);
  const post = async (body: Record<string, unknown>) => {
    setMsg(null);
    try {
      await api(`/workspaces/${workspaceId}/assets/${asset.id}`, { method: "POST", body });
      router.refresh();
    } catch (err) {
      setMsg(errText(t, err));
    }
  };
  const valueLabel = unit ? A.pricePerUnit : asset.kind === "gold" ? A.pricePerGram : asset.kind === "business_equity" ? A.companyValue : A.valueNow;
  return (
    <li className="card space-y-2 p-4 text-sm" data-testid="asset-card" data-kind={asset.kind}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">{asset.name}{asset.symbol ? ` (${asset.symbol})` : ""} · {A.kinds[asset.kind]}</span>
        {asset.closed && <span className="text-muted">{A.closed}</span>}
      </div>
      {asset.kind === "business_equity" && <p className="text-xs text-warning" data-testid="asset-equity-label">{asset.ownershipPercent}% · {A.equityLabel}{asset.companyValue ? ` · ${A.companyValue}: ${asset.companyValue}` : ""}</p>}
      {asset.kind === "gold" && <p className="text-xs text-muted">{asset.weightGrams} g × {asset.purity}{asset.unitPrice ? ` × ${asset.unitPrice}/g` : ""}</p>}
      <p>
        {A.value}: <b data-testid="asset-value-now">{asset.value}</b> {asset.currency}
        {" · "}
        {asset.valueBasis === "cost" ? A.atCost : `${A.valuedOn} ${asset.valuedOn}`}
        {asset.stale && <span className="text-danger" data-testid="asset-stale"> · {A.stale}</span>}
      </p>
      <p className="text-xs text-muted">
        {unit && <>{A.units}: <span data-testid="asset-units">{asset.units}</span> · </>}
        {A.cost}: {asset.cost} · {A.unrealized}: <span data-testid="asset-unrealized">{asset.unrealized}</span> · {A.realized}: {asset.realized} · {A.dividends}: {asset.dividends} · {A.fees}: {asset.fees}
        {" · "}{A.totalReturn}: {asset.totalReturn}{asset.returnPercent ? ` (${asset.returnPercent}%)` : ""}
      </p>
      {asset.netEquity && <p data-testid="asset-net-equity">{A.netEquity}: {asset.netEquity} ({A.loan}: {asset.linkedDebt})</p>}
      {canPost && !asset.closed && (
        <details>
          <summary className="cursor-pointer text-primary">{A.record}</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <select className="input" value={trade.kind} onChange={(e) => setTrade({ ...trade, kind: e.target.value })} data-testid="asset-trade-kind">
              <option value="buy">{A.buy}</option>
              <option value="sell">{A.sell}</option>
              <option value="dividend">{A.dividend}</option>
            </select>
            {unit && trade.kind !== "dividend" ? (
              <>
                <input className="input w-24" inputMode="decimal" placeholder={A.units} value={trade.units} onChange={(e) => setTrade({ ...trade, units: e.target.value })} data-testid="asset-trade-units" />
                <input className="input w-24" inputMode="decimal" placeholder={A.price} value={trade.price} onChange={(e) => setTrade({ ...trade, price: e.target.value })} data-testid="asset-trade-price" />
              </>
            ) : (
              <input className="input w-28" inputMode="decimal" placeholder={A.amount} value={trade.amount} onChange={(e) => setTrade({ ...trade, amount: e.target.value })} data-testid="asset-trade-amount" />
            )}
            {trade.kind !== "dividend" && <input className="input w-20" inputMode="decimal" placeholder={A.fees} value={trade.fees} onChange={(e) => setTrade({ ...trade, fees: e.target.value })} />}
            <select className="input" value={trade.accountId} onChange={(e) => setTrade({ ...trade, accountId: e.target.value })}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <button className="btn-primary" data-testid="asset-trade-save"
              onClick={() => post({ action: "trade", kind: trade.kind, date: today, units: unit && trade.kind !== "dividend" ? trade.units : null, price: unit && trade.kind !== "dividend" ? trade.price : null, amount: unit && trade.kind !== "dividend" ? null : trade.amount, fees: trade.fees || null, accountId: trade.accountId || null })}>
              {A.record}
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label>{A.addValuation}
              <input className="input" type="date" value={val.date} onChange={(e) => setVal({ ...val, date: e.target.value })} />
            </label>
            <input className="input w-28" inputMode="decimal" placeholder={valueLabel} value={val.value} onChange={(e) => setVal({ ...val, value: e.target.value })} data-testid="asset-val-value" />
            <button className="btn-secondary" disabled={!val.value} onClick={() => post({ action: "valuation", date: val.date, value: val.value })} data-testid="asset-val-save">{A.addValuation}</button>
          </div>
        </details>
      )}
      {asset.valuations.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-muted">{A.history} ({asset.valuations.length})</summary>
          <ul className="text-xs">{asset.valuations.map((v) => <li key={v.date}>{v.date}: {v.unitPrice ?? v.value}</li>)}</ul>
        </details>
      )}
      {msg && <p className="text-danger" role="alert">{msg}</p>}
    </li>
  );
}
