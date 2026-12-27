"use client";

import { useEffect, useRef, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter, useSearchParams } from "next/navigation";
import { Btn, Dropdown, Field, Ic, SuggestInput } from "@crumb/ui";
import { Dialog } from "@/components/Dialog";
import { errorMessage } from "@/lib/action-error";
import { composeOnBehalf } from "./compose-actions";

const TYPES: Array<{ key: "bug" | "idea" | "question"; label: string }> = [
  { key: "bug", label: "Bug" },
  { key: "idea", label: "Idea" },
  { key: "question", label: "Question" },
];

export function ComposePanel({ knownAccounts }: { knownAccounts: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [accountName, setAccountName] = useState("");
  const [submitterEmail, setSubmitterEmail] = useState("");
  const [submitterName, setSubmitterName] = useState("");
  const [type, setType] = useState<typeof TYPES[number]["key"]>("idea");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // The command palette's "Compose" lands on /inbox?compose=1: open, then drop
  // the param so a refresh or Back doesn't open it again.
  // router.replace, not history.replaceState: Next.js keeps the old address in
  // its own tree otherwise, and Back then reloads the whole page (Undo is lost).
  const searchParams = useSearchParams();
  useEffect(() => {
    if (searchParams.get("compose") !== "1") return;
    setOpen(true);
    const params = new URLSearchParams(window.location.search);
    params.delete("compose");
    const qs = params.toString();
    router.replace(`${window.location.pathname}${qs ? `?${qs}` : ""}`, { scroll: false });
  }, [searchParams, router]);

  // Closing keeps the draft — only a successful create clears it, so a stray
  // scrim click or Escape can't eat a half-typed email transcription.
  function close() {
    if (pending) return;
    setOpen(false);
    setError(null);
  }

  function reset() {
    setOpen(false);
    setAccountName("");
    setSubmitterEmail("");
    setSubmitterName("");
    setType("idea");
    setTitle("");
    setBody("");
    setError(null);
  }

  function submit() {
    setError(null);
    startTransition(async () => {
      const res = await composeOnBehalf({
        accountName, submitterEmail, submitterName, type, title, body,
      });
      if (res.ok) {
        reset();
        router.push(`/thread/${res.shortId}`);
      } else {
        setError(errorMessage(res.error));
      }
    });
  }

  return (
    <>
      <Btn variant="primary" icon={<Ic.plus style={{ width: 12, height: 12 }} />} onClick={() => setOpen(true)}>
        Compose
      </Btn>
      {open && (
        <ComposeModal
          onClose={close}
          pending={pending}
          error={error}
          submit={submit}
          fields={{
            accountName, setAccountName,
            submitterEmail, setSubmitterEmail,
            submitterName, setSubmitterName,
            type, setType,
            title, setTitle,
            body, setBody,
          }}
          knownAccounts={knownAccounts}
        />
      )}
    </>
  );
}

function ComposeModal({
  onClose, pending, error, submit, fields, knownAccounts,
}: {
  onClose: () => void;
  pending: boolean;
  error: string | null;
  submit: () => void;
  fields: {
    accountName: string; setAccountName: (v: string) => void;
    submitterEmail: string; setSubmitterEmail: (v: string) => void;
    submitterName: string; setSubmitterName: (v: string) => void;
    type: typeof TYPES[number]["key"]; setType: (v: typeof TYPES[number]["key"]) => void;
    title: string; setTitle: (v: string) => void;
    body: string; setBody: (v: string) => void;
  };
  knownAccounts: string[];
}) {
  // Account names match ignoring case on the server (lib/compose.ts), so say
  // up front which account the item lands in, and when it starts a new one.
  const typed = fields.accountName.trim();
  const existing = typed ? knownAccounts.find(n => n.toLowerCase() === typed.toLowerCase()) : undefined;
  const accountRef = useRef<HTMLInputElement>(null);
  // Picking one removes the picker with the warning: focus goes back to the
  // field, after the picker has put it on its own button.
  function pickAccount(name: string) {
    fields.setAccountName(name);
    requestAnimationFrame(() => accountRef.current?.focus());
  }

  // A modal Dialog: the page behind goes inert, Tab stays inside, Escape or
  // the scrim closes it (close() keeps the draft), and focus goes back.
  return (
    <Dialog label="Compose feedback" onClose={onClose} className="sheet" style={{ padding: 20 }}>
      <div className="row between center" style={{ marginBottom: 8 }}>
        <h3 className="serif" style={{ margin: 0, fontSize: 18 }}>Compose feedback</h3>
        <button
          aria-label="Close"
          onClick={onClose}
          disabled={pending}
          style={{ background: "none", border: 0, padding: 5, cursor: "pointer", color: "var(--mute)" }}
        >
          <Ic.x style={{ width: 14, height: 14 }} />
        </button>
      </div>

      <div className="col gap-3">
        <Field label="Customer">
          <SuggestInput
            ref={accountRef}
            className="input"
            suggestions={knownAccounts.map(n => ({ value: n }))}
            onPick={pickAccount}
            placeholder="Acme Co"
            value={fields.accountName}
            onChange={e => fields.setAccountName(e.target.value)}
            disabled={pending}
            autoFocus
            aria-label="Customer"
            aria-describedby={typed && !existing ? "compose-new-account" : undefined}
          />
          {typed && !existing && (
            <div className="row gap-2 center" style={{ flexWrap: "wrap", marginTop: 6 }}>
              <span id="compose-new-account" className="text-xs fw-med">
                This adds a new customer, {typed}.
              </span>
              {knownAccounts.length > 0 && (
                <Dropdown
                  size="sm"
                  ariaLabel="Pick an existing customer"
                  placeholder="Pick an existing one"
                  value={null}
                  disabled={pending}
                  searchable={knownAccounts.length > 8}
                  onChange={pickAccount}
                  options={knownAccounts.map(n => ({ value: n, label: n }))}
                />
              )}
            </div>
          )}
          {existing && existing !== typed && (
            <span className="text-xs muted" style={{ marginTop: 6 }}>Adds to {existing}.</span>
          )}
        </Field>

        <div className="row gap-2" style={{ flexWrap: "wrap" }}>
          <Field label="Their email">
            <input
              className="input"
              type="email"
              placeholder="maya@acme.co"
              value={fields.submitterEmail}
              onChange={e => fields.setSubmitterEmail(e.target.value)}
              disabled={pending}
            />
          </Field>
          <Field label="Their name (optional)">
            <input
              className="input"
              placeholder="Maya"
              value={fields.submitterName}
              onChange={e => fields.setSubmitterName(e.target.value)}
              disabled={pending}
            />
          </Field>
        </div>

        <Field label="Type">
          <Dropdown
            ariaLabel="Type"
            value={fields.type}
            onChange={v => fields.setType(v as typeof fields.type)}
            options={TYPES.map(t => ({ value: t.key, label: t.label }))}
          />
        </Field>

        <Field label="Title">
          <input
            className="input"
            placeholder="Title"
            value={fields.title}
            onChange={e => fields.setTitle(e.target.value)}
            disabled={pending}
          />
        </Field>

        <Field label="Details (optional)">
          <textarea
            className="input"
            rows={4}
            placeholder="What they said"
            value={fields.body}
            onChange={e => fields.setBody(e.target.value)}
            disabled={pending}
          />
        </Field>

        {error && (
          <div className="text-sm" style={{
            background: "var(--err-bg)",
            border: "1px solid var(--err-border)",
            color: "var(--err-text)",
            borderRadius: "var(--r-sm)",
            padding: "8px 10px",
          }}>{error}</div>
        )}

        <div className="row gap-2" style={{ justifyContent: "flex-end" }}>
          <Btn variant="ghost" onClick={onClose} disabled={pending}>Cancel</Btn>
          <Btn variant="primary" icon={<Ic.send style={{ width: 12, height: 12 }} />} onClick={submit} disabled={pending}>
            {pending ? "Creating…" : "Create request"}
          </Btn>
        </div>
      </div>
    </Dialog>
  );
}
