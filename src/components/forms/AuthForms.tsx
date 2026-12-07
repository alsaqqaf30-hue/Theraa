"use client";

import { AlertCircle, CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import type { Dictionary } from "@/lib/i18n";
import { authClient } from "@/lib/auth-client";
import { withBasePath } from "@/lib/base-path";
import { TwoFactorStep } from "./SecurityUI";

type AuthT = Dictionary["auth"];

function errorText(t: AuthT, code?: string, status?: number) {
  if (status === 429) return t.errors.TOO_MANY_REQUESTS;
  const known = code && (t.errors as Record<string, string>)[code];
  return known || t.errors.generic;
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-3 text-sm text-danger">
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{message}</span>
    </div>
  );
}

export function FormSuccess({ message }: { message: string }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-xl border border-success/30 bg-success/10 px-3.5 py-3 text-sm text-success">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{message}</span>
    </div>
  );
}

function safeNext(value: string | null): string {
  // Only allow in-app relative paths to avoid open redirects.
  return value && /^\/app(\/[\w\-/]*)?$/.test(value) ? value : "/app";
}

export function LoginForm({ t, tf }: { t: AuthT; tf: Dictionary["p5"]["twoFactor"] }) {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [needsCode, setNeedsCode] = useState(false);
  const finish = () => {
    router.replace(safeNext(params.get("next")));
    router.refresh();
  };

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setPending(true);
    const form = new FormData(e.currentTarget);
    const next = safeNext(params.get("next"));
    const { data, error } = await authClient.signIn.email({
      email: String(form.get("email")),
      password: String(form.get("password")),
      callbackURL: withBasePath(next),
    });
    setPending(false);
    if (error) {
      setError(errorText(t, error.code, error.status));
      return;
    }
    // M25-F03: with two-step sign-in on, the password only opens the code step.
    if (data && "twoFactorRedirect" in data && data.twoFactorRedirect) {
      setNeedsCode(true);
      return;
    }
    finish();
  }

  if (needsCode) return <TwoFactorStep t={tf} onDone={finish} />;

  return (
    <form onSubmit={onSubmit} className="space-y-5" noValidate={false}>
      <FormError message={error} />
      <div>
        <label htmlFor="email" className="field-label">{t.email}</label>
        <input id="email" name="email" type="email" autoComplete="email" required dir="ltr" className="field-input text-start" />
      </div>
      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <label htmlFor="password" className="text-sm font-medium">{t.password}</label>
          <Link href="/forgot-password" className="text-xs font-medium text-accent-ink hover:underline">{t.forgotPassword}</Link>
        </div>
        <input id="password" name="password" type="password" autoComplete="current-password" required className="field-input" />
      </div>
      <button type="submit" className="btn-primary w-full" disabled={pending}>
        {pending ? t.signingIn : t.signIn}
      </button>
    </form>
  );
}

export function RegisterForm({ t }: { t: AuthT }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const form = new FormData(e.currentTarget);
    const password = String(form.get("password"));
    if (password !== String(form.get("confirmPassword"))) {
      setError(t.errors.PASSWORDS_DO_NOT_MATCH);
      return;
    }
    setPending(true);
    const email = String(form.get("email"));
    const { error } = await authClient.signUp.email({
      name: String(form.get("name")).trim(),
      email,
      password,
      callbackURL: withBasePath("/app"),
    });
    setPending(false);
    if (error) {
      setError(errorText(t, error.code, error.status));
      return;
    }
    router.push(`/check-email?email=${encodeURIComponent(email)}`);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <FormError message={error} />
      <div>
        <label htmlFor="name" className="field-label">{t.name}</label>
        <input id="name" name="name" autoComplete="name" required maxLength={120} className="field-input" />
      </div>
      <div>
        <label htmlFor="email" className="field-label">{t.email}</label>
        <input id="email" name="email" type="email" autoComplete="email" required dir="ltr" className="field-input text-start" />
      </div>
      <div>
        <label htmlFor="password" className="field-label">{t.password}</label>
        <input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={128} aria-describedby="password-hint" className="field-input" />
        <p id="password-hint" className="field-hint">{t.passwordHint}</p>
      </div>
      <div>
        <label htmlFor="confirmPassword" className="field-label">{t.confirmPassword}</label>
        <input id="confirmPassword" name="confirmPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={128} className="field-input" />
      </div>
      <button type="submit" className="btn-primary w-full" disabled={pending}>
        {pending ? t.signingUp : t.signUp}
      </button>
    </form>
  );
}

export function ForgotPasswordForm({ t }: { t: AuthT }) {
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const form = new FormData(e.currentTarget);
    const { error } = await authClient.requestPasswordReset({ email: String(form.get("email")), redirectTo: withBasePath("/reset-password") });
    setPending(false);
    if (error && error.status === 429) setError(t.errors.TOO_MANY_REQUESTS);
    else setDone(true); // Same message whether or not the account exists.
  }
  if (done) return <FormSuccess message={t.resetSent} />;
  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <FormError message={error} />
      <div>
        <label htmlFor="email" className="field-label">{t.email}</label>
        <input id="email" name="email" type="email" autoComplete="email" required dir="ltr" className="field-input text-start" />
      </div>
      <button type="submit" className="btn-primary w-full" disabled={pending}>{t.sendResetLink}</button>
    </form>
  );
}

export function ResetPasswordForm({ t }: { t: AuthT }) {
  const params = useSearchParams();
  const token = params.get("token");
  const [error, setError] = useState<string | null>(params.get("error") ? t.errors.INVALID_TOKEN : null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const newPassword = String(form.get("password"));
    if (newPassword !== String(form.get("confirmPassword"))) return setError(t.errors.PASSWORDS_DO_NOT_MATCH);
    if (!token) return setError(t.errors.INVALID_TOKEN);
    setPending(true);
    const { error } = await authClient.resetPassword({ newPassword, token });
    setPending(false);
    if (error) setError(errorText(t, error.code === "INVALID_TOKEN" ? "INVALID_TOKEN" : error.code, error.status));
    else setDone(true);
  }
  if (done)
    return (
      <div className="space-y-5">
        <FormSuccess message={t.resetDone} />
        <Link href="/login" className="btn-primary w-full">{t.backToLogin}</Link>
      </div>
    );
  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <FormError message={error} />
      <div>
        <label htmlFor="password" className="field-label">{t.newPassword}</label>
        <input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={128} className="field-input" />
        <p className="field-hint">{t.passwordHint}</p>
      </div>
      <div>
        <label htmlFor="confirmPassword" className="field-label">{t.confirmPassword}</label>
        <input id="confirmPassword" name="confirmPassword" type="password" autoComplete="new-password" required minLength={10} className="field-input" />
      </div>
      <button type="submit" className="btn-primary w-full" disabled={pending || !token}>{t.resetSubmit}</button>
    </form>
  );
}
