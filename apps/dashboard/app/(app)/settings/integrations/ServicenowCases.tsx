"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Switch } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import { LocalDate } from "@/components/LocalDate";
import { saveServicenowCases } from "./tracker-actions";

// ServiceNow card > Customer cases: file feedback from CSM cases. The filter
// is ServiceNow's own encoded query (copy it from a list's filter: right-click
// the breadcrumb > Copy query).

const START = [
  { value: "0", label: "From now on" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
];

function caseError(code: string): string {
  switch (code) {
    case "csm_bad_query": return "ServiceNow didn't accept that filter. Copy it from a case list's filter.";
    case "csm_unreachable": return "Couldn't read customer service cases. The user needs read access to sn_customerservice_case.";
    case "tracker_rejected": return "ServiceNow didn't accept the password. Connect again.";
    default: return errorMessage(code);
  }
}

export function ServicenowCases({ on, query, filed, lastAt }: { on: boolean; query: string; filed: number; lastAt: string | null }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(on);
  const [q, setQ] = useState(query);
  const [start, setStart] = useState("0");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const dirty = enabled !== on || q.trim() !== query || (enabled && start !== "0");
  const save = () => startTransition(async () => {
    setError(null); setSaved(false);
    const r = await saveServicenowCases({ on: enabled, query: q, startDays: Number(start) }).catch(() => ({ ok: false as const, error: "csm_unreachable" }));
    if (r.ok) { setSaved(true); setStart("0"); router.refresh(); } else setError(caseError(r.error));
  });
  return (
    <div className="col gap-2" style={{ borderTop: "var(--border)", paddingTop: 12 }}>
      <div className="row gap-3 center" style={{ justifyContent: "space-between" }}>
        <div className="col" style={{ gap: 2 }}>
          <span className="text-sm" style={{ fontWeight: 500 }}>Customer cases</span>
          <span className="text-xs muted">
            {on
              ? <>{filed} {filed === 1 ? "case" : "cases"} brought in{lastAt && <> · checked <LocalDate at={lastAt} time="only" /></>}</>
              : "File feedback from cases and note status changes on them."}
          </span>
        </div>
        <Switch on={enabled} label="File feedback from customer cases" disabled={pending} onClick={() => setEnabled(v => !v)} />
      </div>
      {enabled && (
        <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
          <input className="input mono" value={q} onChange={(e) => setQ(e.target.value)} spellCheck={false}
            placeholder="category=product_feedback^active=true" aria-label="Which cases (encoded query)" style={{ flex: "1 1 260px", maxWidth: 420 }} />
          <Dropdown size="sm" ariaLabel="Start from" value={start} onChange={setStart} options={START}
            buttonStyle={{ width: "auto", minWidth: 130 }} className="dd-inline" />
        </div>
      )}
      {enabled && <span className="text-xs muted">Leave the filter empty to read every case.</span>}
      <div className="row gap-2 center">
        <Btn sm variant="primary" disabled={pending || !dirty} onClick={save}>{pending ? "Checking…" : "Save"}</Btn>
        {saved && !dirty && <span className="text-xs muted">Saved</span>}
        {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
      </div>
    </div>
  );
}
