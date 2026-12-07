"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError } from "@/components/forms/AuthForms";
import { api } from "@/lib/api-client";
import { fmt } from "@/lib/i18n";
import type { Dictionary } from "@/lib/i18n";
import type { P5 } from "./CaptureUI";

const KINDS = ["cash_wallet", "bank_current", "bank_savings", "digital_wallet", "credit_card", "investment"] as const;

type HH = Dictionary["p5"]["household"];

/** `household` set: the family space asks whether the account is shared or private (M24-F07). */
export function AccountForm({ t, workspaceId, currencies, baseCurrency, household }: { t: P5; workspaceId: string; currencies: string[]; baseCurrency: string; household?: { t: HH; personalId: string | null } }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [privateAdded, setPrivateAdded] = useState(false);
  const [currency, setCurrency] = useState(baseCurrency);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  if (!open) {
    return (
      <div className="space-y-2">
        {privateAdded && household && (
          <p className="text-sm text-success" role="status" data-testid="account-private-added">
            {household.t.addedPrivate}{" "}
            {household.personalId && <Link className="font-semibold underline" href={`/app/w/${household.personalId}/accounts`}>{household.t.openPersonal}</Link>}
          </p>
        )}
        <button type="button" className="btn-primary" onClick={() => setOpen(true)} data-testid="account-add">
          <Plus className="size-4" aria-hidden /> {t.accounts.add}
        </button>
      </div>
    );
  }
  return (
    <form
      className="card space-y-4 p-5 sm:p-6"
      data-testid="account-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        setPending(true);
        setError(null);
        try {
          const visibility = household ? String(f.get("visibility") ?? "shared") : null;
          await api(household ? `/workspaces/${workspaceId}/household/accounts` : `/workspaces/${workspaceId}/accounts`, {
            method: "POST",
            body: {
              ...(visibility ? { visibility } : {}),
              kind: f.get("kind"),
              name: String(f.get("name") ?? "").trim(),
              currency,
              openingBalance: String(f.get("opening") ?? "").trim() || null,
              openingDate: String(f.get("openingDate") ?? "") || null,
              fxRate: String(f.get("fxRate") ?? "").trim() || null,
              institutionName: String(f.get("institution") ?? "").trim() || null,
              maskedIdentifier: String(f.get("last4") ?? "").trim() || null,
            },
          });
          setOpen(false);
          setPrivateAdded(visibility === "private");
          router.refresh();
        } catch {
          setError(t.accounts.failed);
        } finally {
          setPending(false);
        }
      }}
    >
      <h2 className="text-base font-semibold">{t.accounts.add}</h2>
      <FormError message={error} />
      <fieldset disabled={pending} className="grid gap-4 sm:grid-cols-2">
        {household && (
          <div className="sm:col-span-2">
            <label className="field-label" htmlFor="acc-vis">{household.t.visibility}</label>
            <select id="acc-vis" name="visibility" className="field-input appearance-auto" defaultValue="shared" data-testid="account-visibility">
              <option value="shared">{household.t.shared}</option>
              <option value="private" disabled={!household.personalId}>{household.t.private}</option>
            </select>
            <p className="field-hint">{household.personalId ? household.t.privacyHint : household.t.needPersonal}</p>
          </div>
        )}
        <div>
          <label className="field-label" htmlFor="acc-name">{t.accounts.name}</label>
          <input id="acc-name" name="name" required maxLength={120} className="field-input" data-testid="account-name" />
        </div>
        <div>
          <label className="field-label" htmlFor="acc-kind">{t.accounts.kind}</label>
          <select id="acc-kind" name="kind" className="field-input appearance-auto" data-testid="account-kind">
            {KINDS.map((k) => (
              <option key={k} value={k}>{t.accounts.kinds[k]}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="acc-cur">{t.fields.currency}</label>
          <select id="acc-cur" className="field-input appearance-auto" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {currencies.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="acc-inst">{t.accounts.institution}</label>
          <input id="acc-inst" name="institution" maxLength={120} className="field-input" />
        </div>
        <div>
          <label className="field-label" htmlFor="acc-last4">{t.accounts.lastFour}</label>
          <input id="acc-last4" name="last4" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} dir="ltr" className="field-input" data-testid="account-last4" />
          <p className="mt-1 text-xs text-muted">{t.accounts.lastFourHint}</p>
        </div>
        <div>
          <label className="field-label" htmlFor="acc-open">{t.accounts.opening}</label>
          <input id="acc-open" name="opening" inputMode="decimal" dir="ltr" className="field-input tabular text-start" aria-describedby="acc-open-hint" data-testid="account-opening" />
          <p id="acc-open-hint" className="field-hint">{t.accounts.openingHint}</p>
        </div>
        <div>
          <label className="field-label" htmlFor="acc-date">{t.accounts.openingDate}</label>
          <input id="acc-date" name="openingDate" type="date" dir="ltr" className="field-input text-start" />
        </div>
        {currency !== baseCurrency && (
          <div>
            <label className="field-label" htmlFor="acc-fx">{fmt(t.fields.fxRate, { currency })}</label>
            <input id="acc-fx" name="fxRate" inputMode="decimal" dir="ltr" className="field-input tabular text-start" />
          </div>
        )}
      </fieldset>
      <button type="submit" className="btn-primary" disabled={pending} data-testid="account-create">{t.accounts.create}</button>
    </form>
  );
}
