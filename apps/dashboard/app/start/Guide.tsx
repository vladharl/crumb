"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Dropdown } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { useAutoRefresh } from "@/components/fresh";
import { RETURN_COOKIE, RETURN_COOKIE_SECONDS, type SetupOption, type SetupQuestion } from "@/lib/setup";
import { importRequestsCsv } from "@/app/(app)/settings/account-mapping/actions";
import { setReplyTarget } from "@/app/(app)/insights/actions";
import { errorMessage } from "@/lib/action-error";
import { finishSetup, publishIdeasPage, saveAnswer, setEmailOthers, setNewRequestsTo } from "./actions";
import s from "./start.module.css";

const WRONG = "That didn't save. Try again.";
type Saved = { ok: boolean; error?: string };

/** The step's one question: a dropdown that keeps the answer. */
export function Question({ question, value, options, label, placeholder }: {
  question: SetupQuestion; value: string | null; options: readonly SetupOption[]; label: string; placeholder: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [picked, setPicked] = useState(value);
  useEffect(() => setPicked(value), [value]);
  const [pending, start] = useTransition();
  return (
    <Dropdown
      ariaLabel={label}
      value={picked}
      placeholder={placeholder}
      disabled={pending}
      buttonStyle={{ width: "100%", minHeight: 44 }}
      options={[...options]}
      onChange={v => {
        const before = picked;
        setPicked(v);
        start(async () => {
          const r: Saved = await saveAnswer(question, v).catch(() => ({ ok: false, error: WRONG }));
          if (r.ok) router.refresh();
          else { setPicked(before); toast.show({ message: r.error ?? WRONG, tone: "error" }); }
        });
      }}
    />
  );
}

/** Any press in here may leave for a provider's sign-in page: remember the step, so its callback comes back to it. */
export function ConnectBox({ step, children }: { step: 1 | 2 | 3; children: ReactNode }) {
  return (
    <div className={s.box} onClickCapture={() => {
      document.cookie = `${RETURN_COOKIE}=${step}; path=/; max-age=${RETURN_COOKIE_SECONDS}; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
    }}>
      {children}
    </div>
  );
}

/** Follows a first sync until its requests show. */
export function Follow({ on }: { on: boolean }) {
  useAutoRefresh(on, 5_000, 5 * 60_000);
  return null;
}

/** Past requests from a file, one per row. Nobody is emailed. */
export function RequestsFile() {
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <p className="text-sm">One request per row, with a title and the customer&apos;s email. Columns for company, details and status come along too. Nobody gets an email.</p>
      <input ref={file} type="file" accept=".csv,text/csv" hidden aria-label="CSV file with requests" onChange={e => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        setMessage(null);
        start(async () => {
          const r = await importRequestsCsv(await f.text()).catch(() => ({ ok: false as const, error: "The import stopped. Try again." }));
          if (!r.ok) { setMessage({ ok: false, text: r.error }); return; }
          setMessage({ ok: true, text: `Imported ${r.created} ${r.created === 1 ? "request" : "requests"}.${r.skipped ? ` Skipped ${r.skipped} ${r.skipped === 1 ? "row" : "rows"} without a title or a valid email.` : ""}` });
          router.refresh();
        });
      }} />
      <div><Btn variant="primary" disabled={pending} aria-busy={pending || undefined} onClick={() => file.current?.click()}>{pending ? "Importing…" : "Choose CSV file"}</Btn></div>
      {message && <p role={message.ok ? "status" : "alert"} className="text-sm" style={message.ok ? undefined : { color: "var(--err-text)" }}>{message.text}</p>}
    </>
  );
}

export function PublishIdeas() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <div><Btn variant="primary" disabled={pending} onClick={() => start(async () => {
        setError(null);
        const r: Saved = await publishIdeasPage().catch(() => ({ ok: false, error: WRONG }));
        if (r.ok) router.refresh(); else setError(r.error ?? WRONG);
      })}>{pending ? "Turning it on…" : "Turn on the ideas page"}</Btn></div>
      {error && <p role="alert" className="text-sm" style={{ color: "var(--err-text)" }}>{error}</p>}
    </>
  );
}

export function CopyLine({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
      <span className="mono text-sm" style={{ overflowWrap: "anywhere", flex: "1 1 200px", minWidth: 0 }}>{text}</span>
      <Btn sm aria-label={label} onClick={async () => {
        await navigator.clipboard.writeText(text).then(() => setCopied(true), () => {});
        setTimeout(() => setCopied(false), 1600);
      }}>{copied ? "Copied" : "Copy"}</Btn>
    </div>
  );
}

const HOURS: SetupOption[] = [
  { value: "4", label: "4 hours" }, { value: "8", label: "8 hours" }, { value: "24", label: "1 day" },
  { value: "48", label: "2 days" }, { value: "72", label: "3 days" },
];

function Choice({ label, value, options, save, disabled }: {
  label: string; value: string; options: SetupOption[]; save: (v: string) => Promise<Saved>; disabled?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [picked, setPicked] = useState(value);
  const [pending, start] = useTransition();
  return (
    <div className={s.field}>
      <span className={s.label}>{label}</span>
      <Dropdown ariaLabel={label} value={picked} options={options} disabled={pending || disabled} searchable={options.length > 8}
        buttonStyle={{ width: "100%", minHeight: 44 }}
        onChange={v => {
          if (v === picked) return;
          const before = picked;
          setPicked(v);
          start(async () => {
            const r = await save(v).catch(() => ({ ok: false, error: WRONG }) as Saved);
            if (r.ok) router.refresh();
            else { setPicked(before); toast.show({ message: r.error ? errorMessage(r.error) : WRONG, tone: "error" }); }
          });
        }} />
    </div>
  );
}

/** Step 4. Each one is already on what Crumb does today, and saves as it is picked. */
export function Choices({ people, meId, assignee, hours, place, emailOthers, can }: {
  people: SetupOption[]; meId: string; assignee: string | null; hours: number; place: string | null; emailOthers: boolean;
  can: { rules: boolean; reply: boolean };
}) {
  const usual = String(hours);
  return (
    <>
      <Choice label="New requests go to" value={assignee ?? "all"} disabled={!can.rules}
        options={[{ value: "all", label: "Whoever takes them first" }, ...people.map(p => (p.value === meId ? { ...p, label: "Me" } : p))]}
        save={v => setNewRequestsTo(v === "all" ? null : v)} />
      <Choice label="Answer customers within" value={usual} disabled={!can.reply}
        options={HOURS.some(h => h.value === usual) ? HOURS : [{ value: usual, label: `${usual} hours` }, ...HOURS]}
        save={v => setReplyTarget(Number(v))} />
      {place && (
        <Choice label="Customers hear back" value={emailOthers ? "crumb" : "you"}
          options={[{ value: "you", label: place }, { value: "crumb", label: "Crumb emails them" }]}
          save={v => setEmailOthers(v === "crumb")} />
      )}
    </>
  );
}

/** Ends the guide, so Home moves on, then opens `href`. */
export function FinishButton({ href, children }: { href: string; children: ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <Btn variant="primary" lg disabled={pending} onClick={() => start(async () => {
      const r: Saved = await finishSetup().catch(() => ({ ok: false, error: WRONG }));
      if (r.ok) router.push(href); else toast.show({ message: r.error ?? WRONG, tone: "error" });
    })}>{children}</Btn>
  );
}
