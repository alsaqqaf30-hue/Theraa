import Link from "next/link";
import { ActionButton, JsonForm } from "@/components/capture/BizFinanceUI";
import { SheetMigration, StatementUpload } from "@/components/capture/StatementUpload";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { getI18n } from "@/lib/i18n/server";
import { listAccounts } from "@/server/services/ledger";
import { getImport, listImports } from "@/server/services/statements";
import { listCategories } from "@/server/services/workspaces";
import { getPageWorkspace } from "../access";

const UUID = /^[0-9a-f-]{36}$/i;

/** Statement import (M07): upload → map → review → post, with history and rollback; Google Sheet migration. */
export default async function ImportPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ t, locale }, sp] = await Promise.all([getI18n(), searchParams]);
  const I = t.p5.imports;
  const ws = ctx.tenantId;
  if (!ctx.permissions.has("transactions:write")) {
    return (
      <div className="space-y-6">
        <PageHeader title={I.title} />
        <p className="card p-4 text-sm">{t.ops.noAccess}</p>
      </div>
    );
  }
  const accounts = (await listAccounts(ctx)).filter((a) => a.kind !== "debit_card").map((a) => ({ id: a.id, name: `${a.name} · ${a.currency}` }));
  const history = await listImports(ctx);
  const imp = sp.id && UUID.test(sp.id) ? await getImport(ctx, sp.id).catch(() => null) : null;
  const cats = (await listCategories(ctx)).filter((c) => !c.archived);
  const name = (c: { nameAr: string; nameEn: string }) => (locale === "ar" ? c.nameAr : c.nameEn);
  const canPost = ctx.permissions.has("transactions:post");
  const canVoid = ctx.permissions.has("transactions:void");
  const base = imp ? `/workspaces/${ws}/statements/${imp.id}` : "";
  const header = imp ? (imp.header ?? imp.preview[0] ?? []) : [];
  const colOpts = header.map((h, i) => ({ value: String(i), label: `${i + 1}. ${h || "—"}` }));
  const optCols = [{ value: "", label: "—" }, ...colOpts];
  const m = imp?.mapping;
  const s = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));
  const editable = imp && ["staged", "partly_committed", "committed", "needs_mapping"].includes(imp.status);

  return (
    <div className="space-y-6" data-testid="import-page">
      <PageHeader title={I.title} subtitle={I.subtitle} />

      <section className="card space-y-3 p-4">
        <StatementUpload t={t.p5} ws={ws} accounts={accounts} />
        <p className="text-xs text-muted">{I.pdfNote}</p>
      </section>

      {imp && (
        <section className="card space-y-4 p-4" data-testid="import-view">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{imp.fileName} · {imp.accountName}</h2>
            <span className="chip bg-surface-2" data-testid="import-status">{I.status[imp.status as keyof typeof I.status] ?? imp.status}</span>
          </div>
          {imp.errors.length > 0 && <p className="text-xs text-muted" data-testid="import-errors">{I.errors}: {imp.errors.map((e) => { const [k, ...rest] = e.split(":"); return `${I.notes[k as keyof typeof I.notes] ?? k}${rest.length ? ` (${rest.join(":")})` : ""}`; }).join(" · ")}</p>}

          {(imp.status === "needs_mapping" || imp.status === "staged") && (
            <details open={imp.status === "needs_mapping"} className="space-y-2">
              <summary className="cursor-pointer text-sm font-medium">{I.mapping}</summary>
              {imp.dateFormatOptions?.ambiguous && <p className="text-sm text-danger" data-testid="import-ambiguous">{I.ambiguous}</p>}
              <div className="overflow-x-auto">
                <table className="w-full text-xs" dir="ltr">
                  <tbody>
                    {imp.preview.slice(0, 6).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="border border-border px-1">{c}</td>)}</tr>)}
                  </tbody>
                </table>
              </div>
              <JsonForm
                t={t.p5}
                path={`${base}/mapping`}
                method="PUT"
                testId="import-mapping"
                submit={I.save}
                fields={[
                  { name: "mapping.headerRow", label: I.headerRow, type: "int", initial: s(m?.headerRow ?? 0) },
                  { name: "mapping.date", label: I.colDate, type: "select", numeric: true, options: colOpts, initial: s(m?.date) },
                  { name: "mapping.description", label: I.colDesc, type: "select", numeric: true, options: colOpts, initial: s(m?.description ?? 1) },
                  { name: "mapping.amount", label: I.colAmount, type: "select", numeric: true, nullable: true, options: optCols, initial: s(m?.amount) },
                  { name: "mapping.debit", label: I.colDebit, type: "select", numeric: true, nullable: true, options: optCols, initial: s(m?.debit) },
                  { name: "mapping.credit", label: I.colCredit, type: "select", numeric: true, nullable: true, options: optCols, initial: s(m?.credit) },
                  { name: "mapping.balance", label: I.colBalance, type: "select", numeric: true, nullable: true, options: optCols, initial: s(m?.balance) },
                  { name: "mapping.reference", label: I.colRef, type: "select", numeric: true, nullable: true, options: optCols, initial: s(m?.reference) },
                  {
                    name: "dateFormat",
                    label: I.dateFormat,
                    type: "select",
                    nullable: true,
                    initial: imp.dateFormat ?? "",
                    options: [{ value: "", label: "—" }, { value: "DMY", label: I.dmy }, { value: "MDY", label: I.mdy }, { value: "YMD", label: I.ymd }],
                  },
                  { name: "openingBalance", label: I.opening, type: "amount" },
                  { name: "closingBalance", label: I.closing, type: "amount" },
                ]}
              />
            </details>
          )}

          {imp.balance && (
            <div className="rounded-lg bg-surface-2 p-3 text-sm" data-testid="import-balance">
              <div className="font-medium">{I.balance}</div>
              {!imp.balance.available ? (
                <p className="text-muted">{I.noBalance} · {I.sum}: <span dir="ltr" className="tabular">{imp.balance.sum}</span></p>
              ) : (
                <>
                  <p className={imp.balance.ok ? "text-success" : "text-danger"} data-testid="import-balance-state">{imp.balance.ok ? I.balanceOk : I.balanceNo}</p>
                  <p dir="ltr" className="tabular text-xs">{imp.balance.opening} + {imp.balance.sum} = {imp.balance.expectedClosing} · {I.closing}: {imp.balance.closing} · {I.difference}: <span data-testid="import-difference">{imp.balance.difference}</span></p>
                  {imp.balance.explanation && <p className="text-xs text-danger">{imp.balance.explanation}</p>}
                </>
              )}
            </div>
          )}

          {imp.rows.length > 0 && (
            <>
              <div className="flex flex-wrap gap-2 text-xs" data-testid="import-counts">
                {Object.entries(imp.counts).filter(([, n]) => n > 0).map(([k, n]) => <span key={k} className="chip bg-surface-2">{I.rowStatus[k as keyof typeof I.rowStatus] ?? k}: {n}</span>)}
              </div>
              {editable && (
                <div className="flex flex-wrap gap-2">
                  {canPost && imp.counts.approved > 0 && <ActionButton t={t.p5} path={`${base}/commit`} body={{}} label={I.commit} testId="import-commit" className="btn-primary text-sm" />}
                  {canPost && imp.counts.approved > 0 && imp.balance?.available && imp.balance.ok && <ActionButton t={t.p5} path={`${base}/commit`} body={{ reconcile: true }} label={I.commitReconcile} testId="import-commit-reconcile" />}
                  {imp.counts.pending > 0 && <ActionButton t={t.p5} path={`${base}/bulk`} body={{ from: "pending", to: "approved" }} label={I.approveAll} testId="import-approve-all" />}
                  {imp.counts.duplicate > 0 && <ActionButton t={t.p5} path={`${base}/bulk`} body={{ from: "duplicate", to: "rejected" }} label={I.rejectDup} testId="import-reject-dup" />}
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="import-rows">
                  <thead className="text-xs text-muted">
                    <tr>
                      <th className="p-1 text-start">#</th>
                      <th className="p-1 text-start">{I.date}</th>
                      <th className="p-1 text-start">{I.description}</th>
                      <th className="p-1 text-end">{I.amount}</th>
                      <th className="p-1 text-end">{I.rowBalance}</th>
                      <th className="p-1 text-start">{I.raw}</th>
                      <th className="p-1" />
                    </tr>
                  </thead>
                  <tbody>
                    {imp.rows.slice(0, 300).map((r) => (
                      <tr key={r.id} className="border-t border-border align-top" data-testid={`import-row-${r.rowNo}`} data-status={r.status}>
                        <td className="p-1 text-xs text-muted">{r.rowNo}</td>
                        <td className="p-1 tabular" dir="ltr">{r.occurredOn ?? "—"}</td>
                        <td className="p-1">{r.description ?? "—"}</td>
                        <td className={`p-1 text-end tabular ${r.amount?.startsWith("-") ? "text-danger" : ""}`} dir="ltr">{r.amount ?? "—"}</td>
                        <td className="p-1 text-end tabular" dir="ltr">{r.balance ?? ""}</td>
                        <td className="p-1 text-xs text-muted" dir="ltr">{r.raw.join(" | ")}</td>
                        <td className="p-1 text-xs">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="chip bg-surface-2">{I.rowStatus[r.status as keyof typeof I.rowStatus] ?? r.status}</span>
                            {r.issues.map((x) => <span key={x} className="chip bg-surface-2 text-danger">{I.issues[x as keyof typeof I.issues] ?? x}</span>)}
                            {editable && !["posted", "rolled_back"].includes(r.status) && (
                              <>
                                {r.status !== "approved" && r.occurredOn && r.amount && <ActionButton t={t.p5} path={`${base}/rows/${r.id}`} method="PATCH" body={{ status: "approved" }} label={I.approve} testId={`row-approve-${r.rowNo}`} />}
                                {r.status !== "rejected" && <ActionButton t={t.p5} path={`${base}/rows/${r.id}`} method="PATCH" body={{ status: "rejected" }} label={I.reject} testId={`row-reject-${r.rowNo}`} />}
                              </>
                            )}
                          </div>
                          {editable && r.status === "pending" && (
                            <details className="mt-1">
                              <summary className="cursor-pointer">{I.fix}</summary>
                              <JsonForm
                                t={t.p5}
                                path={`${base}/rows/${r.id}`}
                                method="PATCH"
                                testId={`row-fix-${r.rowNo}`}
                                submit={I.save}
                                fields={[
                                  { name: "occurredOn", label: I.date, type: "date", initial: r.occurredOn ?? "" },
                                  { name: "amount", label: I.amount, type: "text", initial: r.amount ?? "" },
                                  { name: "categoryId", label: I.category, type: "select", nullable: true, options: [{ value: "", label: "—" }, ...cats.map((c) => ({ value: c.id, label: name(c) }))] },
                                ]}
                              />
                            </details>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {canVoid && imp.counts.posted > 0 && (
                <JsonForm t={t.p5} path={`${base}/rollback`} testId="import-rollback" submit={I.rollback} fields={[{ name: "reason", label: I.reason, required: true }]} />
              )}
            </>
          )}
        </section>
      )}

      <section className="card space-y-2 p-4">
        <h2 className="font-semibold">{I.history}</h2>
        {history.length === 0 ? (
          <p className="text-sm text-muted">{I.none}</p>
        ) : (
          <ul className="divide-y divide-border text-sm" data-testid="import-history">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{h.fileName}</span>
                <span className="text-xs text-muted">{I.status[h.status as keyof typeof I.status] ?? h.status} · {h.postedCount}/{h.rowCount}</span>
                <Link href={`?id=${h.id}`} className="text-xs text-accent" data-testid={`import-open-${h.id}`}>{I.open}</Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {ctx.permissions.has("categories:write") && canPost && (
        <section className="card space-y-2 p-4">
          <h2 className="font-semibold">{I.sheet.title}</h2>
          <SheetMigration t={t.p5} ws={ws} accounts={accounts} />
        </section>
      )}
    </div>
  );
}
