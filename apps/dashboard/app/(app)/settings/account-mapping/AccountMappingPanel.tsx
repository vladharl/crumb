"use client";

import { useRef, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useDone } from "@/lib/useDone";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Ic } from "@crumb/ui";
import { ToolImport } from "./ToolImport";
import { createAccount, renameAccount, deleteAccount, reassignUser, importAccountsCsv, importRequestsCsv } from "./actions";

export type UserView = { id: string; email: string; name: string };
export type AccountView = { id: string; name: string; users: UserView[] };

export function AccountMappingPanel({ initial, isManager, canImport = true, canExport = true, deleting }: { initial: AccountView[]; isManager: boolean; canImport?: boolean; canExport?: boolean; /** Opened to delete this one: it comes alone, asking. */ deleting?: string }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const requestsRef = useRef<HTMLInputElement>(null);
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [confirmDelete, setConfirmDelete] = useState<string | null>(deleting ?? null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pbOpen, setPbOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const n = (k: number, one: string, many = `${one}s`) => `${k.toLocaleString("en-US")} ${k === 1 ? one : many}`;
  // Which import is running, so its own button shows the work.
  const [importing, setImporting] = useState<"accounts" | "requests" | null>(null);
  const importedAccounts = useDone(importing === "accounts", !!error);
  const importedRequests = useDone(importing === "requests", !!error);

  const run = (fn: () => Promise<{ ok: boolean; error?: string } | unknown>, after?: () => void) => {
    setError(null);
    startTransition(async () => {
      const r = (await fn()) as { ok: boolean; error?: string };
      if (r && r.ok === false) setError(r.error ?? "Something went wrong. Try again.");
      else { after?.(); router.refresh(); }
    });
  };

  function add() {
    if (!newName.trim()) return;
    const fd = new FormData(); fd.set("name", newName);
    run(() => createAccount(fd), () => setNewName(""));
  }

  function onImportRequests(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null); setNotice(null);
    setImporting("requests");
    file.text().then(text => {
      startTransition(async () => {
        const r = await importRequestsCsv(text).finally(() => setImporting(null));
        if (!r.ok) setError(r.error);
        else setNotice(`Imported ${n(r.created, "request")} and ${n(r.accountsCreated, "new customer")}. ${n(r.skipped, "row")} skipped. Nobody was emailed.`);
        if (requestsRef.current) requestsRef.current.value = "";
        router.refresh();
      });
    });
  }

  function onImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null); setNotice(null);
    setImporting("accounts");
    file.text().then(text => {
      startTransition(async () => {
        const r = await importAccountsCsv(text).finally(() => setImporting(null));
        if (!r.ok) setError(r.error);
        else setNotice(`Imported ${n(r.accountsCreated, "new customer")} and ${n(r.usersCreated, "new person", "new people")}. ${r.usersUpdated} updated, ${r.skipped} skipped.`);
        if (fileRef.current) fileRef.current.value = "";
        router.refresh();
      });
    });
  }

  return (
    <div className="col gap-4">
      {isManager && !deleting && (
        <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
          <input
            className="input minw-relax"
            value={newName}
            onChange={e => setNewName(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") add(); }}
            aria-label="New customer name"
            placeholder="New customer name"
            style={{ flex: 1, minWidth: 200 }}
          />
          <Btn variant="primary" icon={<Ic.plus style={{ width: 11, height: 11 }} />} onClick={add} disabled={pending || !newName.trim()}>Add customer</Btn>
          {canImport && <>
          <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={onImportFile} style={{ display: "none" }} />
          <Btn variant="ghost" onClick={() => fileRef.current?.click()} disabled={pending || !!importing} aria-busy={importing === "accounts" || undefined} data-done={importedAccounts || undefined} icon={importedAccounts ? <Ic.check style={{ width: 12, height: 12 }} /> : undefined}>{importing === "accounts" ? "Importing…" : importedAccounts ? "Imported" : "Import CSV"}</Btn>
          <input ref={requestsRef} type="file" accept=".csv,text/csv" onChange={onImportRequests} style={{ display: "none" }} />
          <Btn variant="ghost" onClick={() => requestsRef.current?.click()} disabled={pending || !!importing} aria-busy={importing === "requests" || undefined} data-done={importedRequests || undefined} icon={importedRequests ? <Ic.check style={{ width: 12, height: 12 }} /> : undefined} title="A CSV export from Canny, Featurebase, UserVoice or similar">{importing === "requests" ? "Importing…" : importedRequests ? "Imported" : "Import requests"}</Btn>
          <Btn variant="ghost" onClick={() => setPbOpen(o => !o)} aria-expanded={pbOpen} disabled={pending || !!importing}>From another tool</Btn>
          </>}
          {canExport && <a href="/settings/account-mapping/export" className="btn ghost" style={{ textDecoration: "none" }}>
            <Ic.doc style={{ width: 12, height: 12 }} />Export
          </a>}
        </div>
      )}
      {isManager && canImport && pbOpen && <ToolImport onClose={() => setPbOpen(false)} />}
      {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
      {notice && <span className="text-xs muted">{notice}</span>}

      {initial.length === 0 ? (
        <p className="text-sm muted" style={{ margin: 0 }}>No customers yet.</p>
      ) : (
        <div className="col gap-2">
          {initial.filter(a => !deleting || a.id === deleting).map(acc => (
            <div key={acc.id} style={{ border: "var(--border)", borderRadius: "var(--r-sm)", padding: "10px 12px" }} className="col gap-2">
              <div className="row between center" style={{ gap: 12, flexWrap: "wrap" }}>
                {editing?.id === acc.id ? (
                  <div className="row gap-2 center" style={{ flex: 1 }}>
                    <input
                      className="input"
                      aria-label="Customer name"
                      value={editing.name}
                      onChange={e => setEditing({ id: acc.id, name: e.target.value })}
                      style={{ flex: 1 }}
                      autoFocus
                    />
                    <Btn sm variant="primary" onClick={() => run(() => renameAccount(acc.id, editing!.name), () => setEditing(null))} disabled={pending}>Save</Btn>
                    <Btn sm variant="ghost" onClick={() => setEditing(null)}>Cancel</Btn>
                  </div>
                ) : (
                  <>
                    <button
                      onClick={() => setExpanded(s => ({ ...s, [acc.id]: !s[acc.id] }))}
                      style={{ background: "none", border: 0, padding: "4px 0", margin: "-4px 0", cursor: "pointer", color: "var(--ink)", display: "flex", alignItems: "center", gap: 8, flex: "1 1 12rem", minWidth: 0, textAlign: "left" }}
                    >
                      <Ic.chevR style={{ width: 12, height: 12, transform: expanded[acc.id] ? "rotate(90deg)" : "none", transition: "transform 120ms ease", color: "var(--mute)" }} />
                      <span className="fw-med text-md">{acc.name}</span>
                      <span className="text-xs muted">{acc.users.length} {acc.users.length === 1 ? "person" : "people"}</span>
                    </button>
                    {isManager && (
                      <div className="row gap-2 center">
                        <Btn sm variant="ghost" onClick={() => setEditing({ id: acc.id, name: acc.name })}>Rename</Btn>
                        {confirmDelete === acc.id ? (
                          <>
                            <span className="text-xs" style={{ color: "var(--err-text)" }}>Delete customer?</span>
                            <Btn sm variant="danger" onClick={() => run(() => deleteAccount(acc.id), () => { setConfirmDelete(null); if (deleting) router.replace("/settings/account-mapping"); })} disabled={pending}>Delete</Btn>
                            <Btn sm variant="ghost" onClick={() => { setConfirmDelete(null); if (deleting) router.replace("/settings/account-mapping"); }}>Cancel</Btn>
                          </>
                        ) : (
                          <Btn sm variant="ghost" onClick={() => { setConfirmDelete(acc.id); setError(null); }}>Delete</Btn>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>

              {expanded[acc.id] && (
                <div className="col gap-1" style={{ paddingLeft: 20 }}>
                  {acc.users.length === 0 ? (
                    <span className="text-xs muted">Nobody here yet.</span>
                  ) : acc.users.map(u => (
                    <div key={u.id} className="row between center" style={{ gap: 12, flexWrap: "wrap" }}>
                      <span className="text-sm">{u.name} <span className="muted">· {u.email}</span></span>
                      {isManager && initial.length > 1 && (
                        <Dropdown
                          size="sm"
                          ariaLabel={`Move ${u.email} to another customer`}
                          placeholder="Move to…"
                          value={null}
                          disabled={pending}
                          searchable={initial.length > 8}
                          onChange={to => { if (to) run(() => reassignUser(u.id, to)); }}
                          options={initial.filter(a => a.id !== acc.id).map(a => ({ value: a.id, label: a.name }))}
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
