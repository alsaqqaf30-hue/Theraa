"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

export interface Field {
  name: string;
  label: string;
  type?: "text" | "amount" | "date" | "month" | "int" | "select";
  options?: { value: string; label: string }[];
  required?: boolean;
  initial?: string;
  /** Sent as null when empty. */
  nullable?: boolean;
}

const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);

/** One small form that sends its fields as JSON and refreshes the page (M03 forms). */
export function JsonForm({ t, path, method = "POST", fields, fixed, submit, testId }: { t: P5; path: string; method?: "POST" | "PUT" | "DELETE"; fields: Field[]; fixed?: Record<string, unknown>; submit: string; testId: string }) {
  const router = useRouter();
  const init = Object.fromEntries(fields.map((f) => [f.name, f.initial ?? (f.type === "select" ? (f.options?.[0]?.value ?? "") : "")]));
  const [v, setV] = useState<Record<string, string>>(init);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-wrap items-end gap-2 text-sm"
      data-testid={testId}
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        setBusy(true);
        try {
          const body: Record<string, unknown> = { ...fixed };
          for (const f of fields) {
            const x = v[f.name];
            if (x === "" && f.nullable) body[f.name] = null;
            else if (x === "") continue;
            else body[f.name] = f.type === "int" ? Number(x) : x;
          }
          await api(path, { method, body });
          setV(init);
          setMsg(t.bizfin.done);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        } finally {
          setBusy(false);
        }
      }}
    >
      {fields.map((f) => (
        <label key={f.name} className="flex flex-col gap-1">
          <span className="text-xs text-muted">{f.label}</span>
          {f.type === "select" ? (
            <select className="field-input appearance-auto" value={v[f.name]} onChange={(e) => setV({ ...v, [f.name]: e.target.value })} data-testid={`${testId}-${f.name}`}>
              {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ) : (
            <input
              className="field-input"
              dir={f.type === "text" ? "auto" : "ltr"}
              type={f.type === "date" ? "date" : f.type === "month" ? "month" : "text"}
              inputMode={f.type === "amount" ? "decimal" : f.type === "int" ? "numeric" : undefined}
              required={f.required}
              value={v[f.name]}
              onChange={(e) => setV({ ...v, [f.name]: e.target.value })}
              data-testid={`${testId}-${f.name}`}
            />
          )}
        </label>
      ))}
      <button className="btn-primary" disabled={busy} type="submit" data-testid={`${testId}-submit`}>{submit}</button>
      {msg && <span role="status" className="text-xs text-muted" data-testid={`${testId}-msg`}>{msg}</span>}
    </form>
  );
}

/** Direct / overhead switch per expense category (M03-F07). */
export function CostClassSelect({ t, workspaceId, categoryId, value }: { t: P5; workspaceId: string; categoryId: string; value: string | null }) {
  const router = useRouter();
  const B = t.bizfin;
  return (
    <select
      className="field-input appearance-auto"
      defaultValue={value ?? "overhead"}
      data-testid="bf-cost-class"
      aria-label={B.costClass}
      onChange={async (e) => {
        await api(`/workspaces/${workspaceId}/business/cost-classes`, { method: "PUT", body: { categoryId, costClass: e.target.value } });
        router.refresh();
      }}
    >
      <option value="overhead">{B.overheadCost}</option>
      <option value="direct">{B.directCost}</option>
    </select>
  );
}
