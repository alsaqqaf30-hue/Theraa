"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api-client";
import { CURRENCY_CODES } from "@/lib/money/currencies";
import type { Dictionary } from "@/lib/i18n";

type HH = Dictionary["p5"]["household"];

/** M24-F07: create a family space. */
export function HouseholdForm({ t, currencyLabel }: { t: HH; currencyLabel: string }) {
  const router = useRouter();
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  return (
    <form
      className="space-y-4"
      data-testid="household-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        setPending(true);
        setError(false);
        try {
          const ws = await api<{ id: string }>("/workspaces/households", { method: "POST", body: { displayName: String(f.get("name") ?? "").trim(), baseCurrency: f.get("currency") } });
          router.replace(`/app/w/${ws.id}/household`);
          router.refresh();
        } catch {
          setPending(false);
          setError(true);
        }
      }}
    >
      <div>
        <label className="field-label" htmlFor="hh-name">{t.name}</label>
        <input id="hh-name" name="name" required maxLength={120} className="field-input" data-testid="household-name" />
      </div>
      <div>
        <label className="field-label" htmlFor="hh-cur">{currencyLabel}</label>
        <select id="hh-cur" name="currency" defaultValue="AED" className="field-input appearance-auto">
          {CURRENCY_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      {error && <p className="text-sm text-danger" role="alert">{t.failed}</p>}
      <button type="submit" className="btn-primary" disabled={pending} data-testid="household-create">{t.create}</button>
    </form>
  );
}
