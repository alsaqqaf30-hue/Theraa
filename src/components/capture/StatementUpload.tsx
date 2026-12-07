"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

async function toBase64(f: File) {
  const buf = new Uint8Array(await f.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}
const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);

/** M07: picks an account and a CSV/XLSX file, stages it, then opens the review screen. */
export function StatementUpload({ t, ws, accounts }: { t: P5; ws: string; accounts: { id: string; name: string }[] }) {
  const I = t.imports;
  const router = useRouter();
  const [account, setAccount] = useState(accounts[0]?.id ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <form
      className="flex flex-wrap items-end gap-2 text-sm"
      data-testid="stmt-upload"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file || !account) return;
        setBusy(true);
        setMsg(null);
        try {
          const r = await api<{ id: string }>(`/workspaces/${ws}/statements`, { method: "POST", body: { fileName: file.name, contentBase64: await toBase64(file), accountId: account } });
          router.push(`?id=${r.id}`);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted">{I.account}</span>
        <select className="input" value={account} onChange={(e) => setAccount(e.target.value)} data-testid="stmt-account">
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted">{I.file}</span>
        <input type="file" accept=".csv,.txt,.tsv,.xlsx" className="input" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="stmt-file" />
      </label>
      <button className="btn-primary" disabled={busy || !file || !account} data-testid="stmt-upload-submit">{busy ? I.uploading : I.upload}</button>
      {msg && <p className="w-full text-xs text-danger" role="alert">{msg}</p>}
    </form>
  );
}

interface DryRun {
  counts: { expenses: number; income: number; skipped: number; categories: number; targets: number };
  categoryMapping: { name: string; kind: string; action: "create" | "existing" }[];
  dateIssues: { sheet: string; rowNo: number; value: string; issue: string }[];
  totals: { expenses: string; income: string; net: string };
  dateFormatOptions: { ambiguous: boolean };
}

/** M07-F14: Google Sheet (.xlsx export) migration. Dry run first; the file is never changed. */
export function SheetMigration({ t, ws, accounts }: { t: P5; ws: string; accounts: { id: string; name: string }[] }) {
  const S = t.imports.sheet;
  const router = useRouter();
  const [account, setAccount] = useState(accounts[0]?.id ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [fmt, setFmt] = useState("");
  const [dry, setDry] = useState<DryRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (dryRun: boolean) => {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    try {
      const body = { dryRun, fileName: file.name, contentBase64: await toBase64(file), accountId: account || null, dateFormat: fmt || null };
      if (dryRun) setDry(await api<DryRun>(`/workspaces/${ws}/statements/sheet-migration`, { method: "POST", body }));
      else {
        const r = await api<{ importId: string }>(`/workspaces/${ws}/statements/sheet-migration`, { method: "POST", body });
        setMsg(S.done);
        router.push(`?id=${r.importId}`);
        router.refresh();
      }
    } catch (err) {
      setMsg(errText(t, err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 text-sm" data-testid="sheet-migration">
      <p className="text-xs text-muted">{S.hint}</p>
      <div className="flex flex-wrap items-end gap-2">
        <select className="input" value={account} onChange={(e) => setAccount(e.target.value)} data-testid="sheet-account">
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <input type="file" accept=".xlsx" className="input" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setDry(null); }} data-testid="sheet-file" />
        <select className="input" value={fmt} onChange={(e) => setFmt(e.target.value)} data-testid="sheet-date-format">
          <option value="">{t.imports.dateFormat}</option>
          <option value="DMY">{t.imports.dmy}</option>
          <option value="MDY">{t.imports.mdy}</option>
        </select>
        <button type="button" className="btn-secondary" disabled={busy || !file} onClick={() => run(true)} data-testid="sheet-dry">{S.dry}</button>
        <button type="button" className="btn-primary" disabled={busy || !file || !dry || !account} onClick={() => run(false)} data-testid="sheet-commit">{S.commit}</button>
      </div>
      {dry && (
        <div className="space-y-2 rounded-lg bg-surface-2 p-3" data-testid="sheet-dry-result">
          <p>{S.rows}: <span dir="ltr" className="tabular">{dry.counts.expenses} / {dry.counts.income}</span> · {S.targets}: {dry.counts.targets}</p>
          <p>{S.totals}: <span dir="ltr" className="tabular">−{dry.totals.expenses} / +{dry.totals.income} = {dry.totals.net}</span></p>
          <p>{S.cats}: {dry.categoryMapping.map((m) => `${m.name} (${m.action === "create" ? S.create : S.existing})`).join("، ")}</p>
          {dry.dateFormatOptions.ambiguous && !fmt && <p className="text-danger">{t.imports.ambiguous}</p>}
          {dry.dateIssues.length > 0 && <p className="text-danger">{S.dateIssues}: {dry.dateIssues.map((d) => `${d.sheet}#${d.rowNo} «${d.value}»`).join("، ")}</p>}
        </div>
      )}
      {msg && <p className="text-xs" role="status">{msg}</p>}
    </div>
  );
}
