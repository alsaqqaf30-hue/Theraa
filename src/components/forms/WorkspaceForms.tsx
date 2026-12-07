"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Dictionary } from "@/lib/i18n";
import { ApiClientError, api } from "@/lib/api-client";
import { FormError, FormSuccess } from "./AuthForms";
import { CurrencySelect, MonthSelect, SelectField, TextField, TimezoneSelect } from "./fields";

type T = Pick<Dictionary, "onboarding" | "business" | "common" | "months" | "workspaceSettings" | "profile" | "weekdays">;

const emptyToNull = (v: FormDataEntryValue | null) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s.length ? s : null;
};

function useSubmit() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  return { error, setError, pending, setPending };
}

export function OnboardingForm({ t, locale, defaultName }: { t: T; locale: "ar" | "en"; defaultName: string }) {
  const router = useRouter();
  const s = useSubmit();
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    s.setPending(true);
    s.setError(null);
    const f = new FormData(e.currentTarget);
    try {
      const ws = await api<{ id: string }>("/workspaces/personal", {
        method: "POST",
        body: {
          displayName: emptyToNull(f.get("displayName")) ?? undefined,
          baseCurrency: f.get("baseCurrency"),
          timezone: f.get("timezone"),
          fiscalYearStartMonth: Number(f.get("fiscalYearStartMonth")),
        },
      });
      router.replace(`/app/w/${ws.id}`);
      router.refresh();
    } catch (err) {
      s.setPending(false);
      if (err instanceof ApiClientError && err.code === "CONFLICT") {
        router.replace("/app");
        return;
      }
      s.setError(t.common.errorGeneric);
    }
  }
  return (
    <form onSubmit={onSubmit} className="space-y-5" data-testid="onboarding-form">
      <FormError message={s.error} />
      <TextField id="displayName" name="displayName" label={t.onboarding.displayName} defaultValue={defaultName} placeholder={t.onboarding.displayNamePlaceholder} maxLength={120} />
      <CurrencySelect id="baseCurrency" label={t.onboarding.baseCurrency} locale={locale} hint={t.onboarding.baseCurrencyHint} />
      <div className="grid gap-5 sm:grid-cols-2">
        <TimezoneSelect id="timezone" label={t.onboarding.timezone} />
        <MonthSelect id="fiscalYearStartMonth" label={t.onboarding.fiscalYearStart} months={t.months} />
      </div>
      <button type="submit" className="btn-primary w-full sm:w-auto" disabled={s.pending}>
        {s.pending ? t.common.saving : t.onboarding.submit}
      </button>
    </form>
  );
}

export function BusinessForm({ t, locale }: { t: T; locale: "ar" | "en" }) {
  const router = useRouter();
  const s = useSubmit();
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    s.setPending(true);
    s.setError(null);
    const f = new FormData(e.currentTarget);
    try {
      const ws = await api<{ id: string }>("/workspaces/businesses", {
        method: "POST",
        body: {
          legalName: String(f.get("legalName") ?? "").trim(),
          tradeName: emptyToNull(f.get("tradeName")),
          baseCurrency: f.get("baseCurrency"),
          timezone: f.get("timezone"),
          fiscalYearStartMonth: Number(f.get("fiscalYearStartMonth")),
          tradeLicenseNumber: emptyToNull(f.get("tradeLicenseNumber")),
          taxRegistrationNumber: emptyToNull(f.get("taxRegistrationNumber")),
          contactEmail: emptyToNull(f.get("contactEmail")),
        },
      });
      router.replace(`/app/w/${ws.id}`);
      router.refresh();
    } catch {
      s.setPending(false);
      s.setError(t.common.errorGeneric);
    }
  }
  return (
    <form onSubmit={onSubmit} className="space-y-5" data-testid="business-form">
      <FormError message={s.error} />
      <TextField id="legalName" name="legalName" label={t.business.legalName} placeholder={t.business.legalNamePlaceholder} required maxLength={160} />
      <TextField id="tradeName" name="tradeName" label={t.business.tradeName} maxLength={160} optionalLabel={t.common.optional} />
      <div className="grid gap-5 sm:grid-cols-2">
        <CurrencySelect id="baseCurrency" label={t.onboarding.baseCurrency} locale={locale} hint={t.onboarding.baseCurrencyHint} />
        <MonthSelect id="fiscalYearStartMonth" label={t.onboarding.fiscalYearStart} months={t.months} />
        <TimezoneSelect id="timezone" label={t.onboarding.timezone} />
        <TextField id="tradeLicenseNumber" name="tradeLicenseNumber" label={t.business.tradeLicenseNumber} maxLength={64} dir="ltr" optionalLabel={t.common.optional} />
        <TextField id="taxRegistrationNumber" name="taxRegistrationNumber" label={t.business.taxRegistrationNumber} hint={t.business.trnHint} pattern="[0-9]{15}" inputMode="numeric" maxLength={15} dir="ltr" optionalLabel={t.common.optional} />
        <TextField id="contactEmail" name="contactEmail" type="email" label={t.business.contactEmail} maxLength={254} dir="ltr" optionalLabel={t.common.optional} />
      </div>
      <button type="submit" className="btn-primary w-full sm:w-auto" disabled={s.pending}>
        {s.pending ? t.common.saving : t.business.submit}
      </button>
    </form>
  );
}

interface WorkspaceDetail {
  id: string;
  kind: "personal" | "business" | "household";
  displayName: string;
  baseCurrency: string;
  timezone: string;
  fiscalYearStartMonth: number;
  version: number;
  business: null | { legalName: string; tradeName: string | null; tradeLicenseNumber: string | null; taxRegistrationNumber: string | null; contactEmail: string | null; contactPhone: string | null; industry: string | null };
}

export function WorkspaceSettingsForm({ t, locale, workspace, canEdit }: { t: T; locale: "ar" | "en"; workspace: WorkspaceDetail; canEdit: boolean }) {
  const router = useRouter();
  const s = useSubmit();
  const [version, setVersion] = useState(workspace.version);
  const [saved, setSaved] = useState(false);
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    s.setPending(true);
    s.setError(null);
    setSaved(false);
    const f = new FormData(e.currentTarget);
    try {
      const updated = await api<WorkspaceDetail>(`/workspaces/${workspace.id}`, {
        method: "PATCH",
        body: {
          version,
          displayName: String(f.get("displayName") ?? "").trim(),
          timezone: f.get("timezone"),
          fiscalYearStartMonth: Number(f.get("fiscalYearStartMonth")),
          ...(workspace.kind === "business"
            ? {
                business: {
                  legalName: String(f.get("legalName") ?? "").trim(),
                  tradeName: emptyToNull(f.get("tradeName")),
                  tradeLicenseNumber: emptyToNull(f.get("tradeLicenseNumber")),
                  taxRegistrationNumber: emptyToNull(f.get("taxRegistrationNumber")),
                  contactEmail: emptyToNull(f.get("contactEmail")),
                  contactPhone: emptyToNull(f.get("contactPhone")),
                  industry: emptyToNull(f.get("industry")),
                },
              }
            : {}),
        },
      });
      setVersion(updated.version);
      setSaved(true);
      router.refresh();
    } catch (err) {
      s.setError(err instanceof ApiClientError && err.code === "CONFLICT" ? t.workspaceSettings.conflict : t.common.errorGeneric);
    } finally {
      s.setPending(false);
    }
  }
  const b = workspace.business;
  return (
    <form onSubmit={onSubmit} className="space-y-6" data-testid="workspace-settings-form">
      <FormError message={s.error} />
      {saved && <FormSuccess message={t.common.saved} />}
      <fieldset disabled={!canEdit || s.pending} className="space-y-5">
        <TextField id="displayName" name="displayName" label={t.workspaceSettings.nameLabel} defaultValue={workspace.displayName} required maxLength={120} />
        <div className="grid gap-5 sm:grid-cols-2">
          <CurrencySelect id="baseCurrency" label={t.onboarding.baseCurrency} locale={locale} defaultValue={workspace.baseCurrency} hint={t.onboarding.baseCurrencyHint} disabled />
          <TimezoneSelect id="timezone" label={t.onboarding.timezone} defaultValue={workspace.timezone} />
          <MonthSelect id="fiscalYearStartMonth" label={t.onboarding.fiscalYearStart} months={t.months} defaultValue={workspace.fiscalYearStartMonth} />
        </div>
        {b && (
          <div className="space-y-5 border-t border-border pt-6">
            <h2 className="text-base font-semibold">{t.business.profileTitle}</h2>
            <TextField id="legalName" name="legalName" label={t.business.legalName} defaultValue={b.legalName} required maxLength={160} />
            <div className="grid gap-5 sm:grid-cols-2">
              <TextField id="tradeName" name="tradeName" label={t.business.tradeName} defaultValue={b.tradeName} maxLength={160} optionalLabel={t.common.optional} />
              <TextField id="tradeLicenseNumber" name="tradeLicenseNumber" label={t.business.tradeLicenseNumber} defaultValue={b.tradeLicenseNumber} dir="ltr" maxLength={64} optionalLabel={t.common.optional} />
              <TextField id="taxRegistrationNumber" name="taxRegistrationNumber" label={t.business.taxRegistrationNumber} defaultValue={b.taxRegistrationNumber} hint={t.business.trnHint} pattern="[0-9]{15}" inputMode="numeric" dir="ltr" maxLength={15} optionalLabel={t.common.optional} />
              <TextField id="contactEmail" name="contactEmail" type="email" label={t.business.contactEmail} defaultValue={b.contactEmail} dir="ltr" maxLength={254} optionalLabel={t.common.optional} />
              <TextField id="contactPhone" name="contactPhone" type="tel" label={t.business.contactPhone} defaultValue={b.contactPhone} dir="ltr" inputMode="tel" maxLength={20} optionalLabel={t.common.optional} />
              <TextField id="industry" name="industry" label={t.business.industry} defaultValue={b.industry} maxLength={80} optionalLabel={t.common.optional} />
            </div>
          </div>
        )}
        {canEdit && (
          <button type="submit" className="btn-primary" disabled={s.pending}>
            {s.pending ? t.common.saving : t.common.save}
          </button>
        )}
      </fieldset>
    </form>
  );
}

export function PreferencesForm({
  t,
  locale,
  profile,
  onSave,
}: {
  t: T;
  locale: "ar" | "en";
  profile: { displayName: string; locale: string; theme: string; timezone: string; defaultCurrency: string; weekStartsOn: number };
  onSave: (input: unknown) => Promise<{ ok: boolean }>;
}) {
  const router = useRouter();
  const s = useSubmit();
  const [saved, setSaved] = useState(false);
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    s.setPending(true);
    s.setError(null);
    setSaved(false);
    const f = new FormData(e.currentTarget);
    const res = await onSave({
      displayName: String(f.get("displayName") ?? "").trim(),
      locale: f.get("locale"),
      theme: f.get("theme"),
      timezone: f.get("timezone"),
      defaultCurrency: f.get("defaultCurrency"),
      weekStartsOn: Number(f.get("weekStartsOn")),
    });
    s.setPending(false);
    if (!res.ok) return s.setError(t.common.errorGeneric);
    setSaved(true);
    const theme = String(f.get("theme"));
    const root = document.documentElement;
    root.dataset.themePref = theme;
    root.classList.toggle("dark", theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches));
    router.refresh();
  }
  return (
    <form onSubmit={onSubmit} className="space-y-5" data-testid="preferences-form">
      <FormError message={s.error} />
      {saved && <FormSuccess message={t.common.saved} />}
      <TextField id="displayName" name="displayName" label={t.profile.displayName} defaultValue={profile.displayName} required maxLength={120} />
      <div className="grid gap-5 sm:grid-cols-2">
        <SelectField id="locale" name="locale" label={t.profile.language} defaultValue={profile.locale} options={[{ value: "ar", label: "العربية" }, { value: "en", label: "English" }]} />
        <SelectField id="theme" name="theme" label={t.profile.theme} defaultValue={profile.theme} options={(["system", "light", "dark"] as const).map((v) => ({ value: v, label: t.profile.themes[v] }))} />
        <TimezoneSelect id="timezone" label={t.profile.timezone} defaultValue={profile.timezone} />
        <CurrencySelect id="defaultCurrency" name="defaultCurrency" label={t.profile.defaultCurrency} locale={locale} defaultValue={profile.defaultCurrency} />
        <SelectField id="weekStartsOn" name="weekStartsOn" label={t.profile.weekStart} defaultValue={profile.weekStartsOn} options={t.weekdays.map((d, i) => ({ value: i, label: d }))} />
      </div>
      <button type="submit" className="btn-primary" disabled={s.pending}>
        {s.pending ? t.common.saving : t.common.save}
      </button>
    </form>
  );
}
