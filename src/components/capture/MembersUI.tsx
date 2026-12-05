"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError } from "@/components/forms/AuthForms";
import { ApiClientError, api } from "@/lib/api-client";
import { fmt } from "@/lib/i18n";
import type { Ops } from "./CaptureUI";

type Role = "admin" | "accountant" | "manager" | "contributor" | "viewer";
const ROLES: Role[] = ["admin", "accountant", "manager", "contributor", "viewer"];
const msg = (err: unknown, fallback: string) => (err instanceof ApiClientError ? `${fallback} (${err.message})` : fallback);

export function InviteForm({ ops, workspaceId, failed }: { ops: Ops; workspaceId: string; failed: string }) {
  const router = useRouter();
  const m = ops.members;
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("contributor");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  return (
    <form
      className="card space-y-3 p-4"
      data-testid="invite-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setError(null);
        setDone(false);
        try {
          await api(`/workspaces/${workspaceId}/invitations`, { method: "POST", body: { email, role } });
          setEmail("");
          setDone(true);
          router.refresh();
        } catch (err) {
          setError(msg(err, failed));
        } finally {
          setPending(false);
        }
      }}
    >
      <h2 className="font-semibold">{m.invite}</h2>
      <FormError message={error} />
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label className="field-label" htmlFor="inv-email">{m.email}</label>
          <input id="inv-email" type="email" required className="field-input text-start" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="invite-email" />
        </div>
        <div>
          <label className="field-label" htmlFor="inv-role">{m.role}</label>
          <select id="inv-role" className="field-input appearance-auto" value={role} onChange={(e) => setRole(e.target.value as Role)} data-testid="invite-role">
            {ROLES.map((r) => (
              <option key={r} value={r}>{m.roles[r]}</option>
            ))}
          </select>
        </div>
      </div>
      <p className="text-xs text-muted">{m.roleHints[role]}</p>
      <button type="submit" className="btn-primary" disabled={pending} data-testid="invite-send">{m.send}</button>
      {done && <p className="text-sm text-success" role="status" data-testid="invite-created">{m.inviteCreated}</p>}
    </form>
  );
}

export function RevokeInvite({ ops, workspaceId, id }: { ops: Ops; workspaceId: string; id: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className="btn-ghost min-h-9 px-2 text-xs text-danger"
      onClick={async () => {
        await api(`/workspaces/${workspaceId}/invitations/${id}`, { method: "DELETE" }).catch(() => null);
        router.refresh();
      }}
      data-testid="invite-revoke"
    >
      {ops.members.revokeInvite}
    </button>
  );
}

export function MemberControls({
  ops,
  workspaceId,
  member,
  grantable,
  permissionLabels,
  failed,
}: {
  ops: Ops;
  workspaceId: string;
  member: { membershipId: string; role: Role; grants: { permission: string; effect: "allow" | "deny" }[] };
  grantable: string[];
  permissionLabels: Record<string, string>;
  failed: string;
}) {
  const router = useRouter();
  const m = ops.members;
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      router.refresh();
    } catch (err) {
      setError(msg(err, failed));
    }
  };
  const effectOf = (p: string) => member.grants.find((g) => g.permission === p)?.effect ?? "";
  return (
    <div className="w-full space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={`role-${member.membershipId}`}>{m.changeRole}</label>
        <select
          id={`role-${member.membershipId}`}
          className="field-input min-h-9 w-44 appearance-auto py-1 text-xs"
          value={member.role}
          onChange={(e) => run(() => api(`/workspaces/${workspaceId}/members/${member.membershipId}`, { method: "PATCH", body: { role: e.target.value } }))}
          data-testid="member-role"
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>{m.roles[r]}</option>
          ))}
        </select>
        <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => setOpen(!open)} aria-expanded={open} data-testid="member-grants-toggle">
          {m.grants}{member.grants.length ? ` (${member.grants.length})` : ""}
        </button>
        <button type="button" className="btn-ghost min-h-9 px-2 text-xs text-danger" onClick={() => run(() => api(`/workspaces/${workspaceId}/members/${member.membershipId}`, { method: "DELETE" }))} data-testid="member-remove">
          {m.remove}
        </button>
      </div>
      {open && (
        <div className="rounded-xl border border-border p-3" data-testid="member-grants">
          <p className="mb-2 text-xs text-muted">{m.grantsHint}</p>
          <ul className="grid gap-2 sm:grid-cols-2">
            {grantable.map((p) => (
              <li key={p} className="flex items-center justify-between gap-2 text-xs">
                <span>{permissionLabels[p] ?? p}</span>
                <select
                  aria-label={permissionLabels[p] ?? p}
                  className="field-input min-h-8 w-28 appearance-auto py-0.5 text-xs"
                  value={effectOf(p)}
                  onChange={(e) => run(() => api(`/workspaces/${workspaceId}/members/${member.membershipId}/grants`, { method: "PUT", body: { permission: p, effect: e.target.value || null } }))}
                  data-testid={`grant-${p}`}
                >
                  <option value="">{m.none}</option>
                  <option value="allow">{m.allow}</option>
                  <option value="deny">{m.deny}</option>
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}

export function AcceptInvite({ ops, token, workspaceName, role, failed }: { ops: Ops; token: string; workspaceName: string; role: string; failed: string }) {
  const router = useRouter();
  const a = ops.members.accept;
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  return (
    <div className="card max-w-lg space-y-4 p-6" data-testid="invite-accept">
      <p>{fmt(a.body, { name: workspaceName, role: ops.members.roles[role as Role] ?? role })}</p>
      <FormError message={error} />
      <button
        type="button"
        className="btn-primary"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          try {
            const r = await api<{ workspaceId: string }>(`/invitations/${token}`, { method: "POST" });
            router.push(`/app/w/${r.workspaceId}`);
          } catch (err) {
            setError(msg(err, failed));
            setPending(false);
          }
        }}
        data-testid="invite-accept-button"
      >
        {a.button}
      </button>
    </div>
  );
}
