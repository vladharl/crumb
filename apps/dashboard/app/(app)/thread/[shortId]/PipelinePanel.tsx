"use client";

import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Card, CardHead, Dropdown, Ic } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { formatArr } from "@/lib/priority";
import { daysUntil, renewingArr } from "@/lib/pipeline";
import type { DealView, ThreadPipeline } from "@/lib/pipeline-db";
import { linkOpportunity, unlinkOpportunity } from "./pipeline-actions";

const KIND_LABEL = { open: "Open", won: "Won", lost: "Lost" } as const;
const KIND_TONE = {
  open: { bg: "var(--tint-blue, #E6EEDB)", fg: "var(--accent-deep, #1D5540)" },
  won: { bg: "var(--green-soft, #E5F5EC)", fg: "var(--green-deep, #245C3D)" },
  lost: { bg: "var(--cream-2, #F1F0E8)", fg: "var(--mute, #6b6a75)" },
} as const;

const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

// The CRM deals this request matters to, each counted once, and the ARR of
// the accounts asking that renews soon. Teammates link deals here; the
// Salesforce app links the deal a request was logged from.
export function PipelinePanel({ itemShortId, data, canManage, nowMs }: {
  itemShortId: string;
  data: ThreadPipeline;
  canManage: boolean;
  nowMs: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const renew = renewingArr(data.renewals, nowMs);

  const run = (fn: () => Promise<{ ok: boolean }>, fail: string) => start(async () => {
    const r = await fn();
    if (!r.ok) { toast.show({ message: fail, tone: "error" }); return; }
    router.refresh();
  });

  const totals: Array<[string, number]> = [
    ["Open", data.pipelineOpenArrCents],
    ["Won", data.pipelineWonArrCents],
    ["Lost", data.pipelineLostArrCents],
  ];

  return (
    <Card>
      <CardHead title="Pipeline" after={data.linked.length ? <span className="text-xs muted">{data.linked.length} {data.linked.length === 1 ? "deal" : "deals"}</span> : null} />
      <div className="card-body col gap-3">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
          {totals.map(([label, cents]) => (
            <div key={label} className="col" style={{ gap: 2, padding: "7px 9px", borderRadius: 10, background: "var(--cream-2, #F1F0E8)" }}>
              <span className="text-2xs muted">{label}</span>
              <span className="mono text-sm" style={{ fontWeight: 500 }}>{formatArr(cents, "", "$0")}</span>
            </div>
          ))}
        </div>

        {data.linked.length > 0 && (
          <ul className="col gap-2" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {data.linked.map(d => <DealRow key={d.id} d={d} canManage={canManage} busy={busy}
              onUnlink={() => run(() => unlinkOpportunity(itemShortId, d.id), "Couldn't unlink the deal.")} />)}
          </ul>
        )}

        {canManage && data.candidates.length > 0 && (
          <Dropdown
            size="sm"
            ariaLabel="Link a deal"
            placeholder="Link a deal"
            value={null}
            disabled={busy}
            searchable={data.candidates.length > 6}
            buttonStyle={{ width: "100%" }}
            options={data.candidates.map(d => ({
              value: d.id,
              label: `${d.name} · ${KIND_LABEL[d.kind]} · ${formatArr(d.amountCents, "", "$0")}`,
            }))}
            onChange={(id) => run(() => linkOpportunity(itemShortId, id), "Couldn't link the deal.")}
          />
        )}
        {data.linked.length === 0 && data.candidates.length === 0 && (
          <span className="text-xs muted">No deals for the customers asking.</span>
        )}

        {data.renewals.length > 0 && (
          <div className="col gap-1" style={{ borderTop: "var(--border)", paddingTop: 10 }}>
            <span className="eyebrow">Renewing</span>
            <div className="row gap-2" style={{ flexWrap: "wrap" }}>
              {([["30 days", renew.d30ArrCents], ["90 days", renew.d90ArrCents], ["180 days", renew.d180ArrCents]] as const).map(([w, c]) => (
                <span key={w} className="text-xs" style={{ padding: "3px 8px", borderRadius: 999, background: c > 0 ? "var(--amber-soft, #FFF6D6)" : "var(--cream-2, #F1F0E8)", color: c > 0 ? "var(--amber-deep, #6E5410)" : "var(--mute)" }}>
                  <span className="mono" style={{ fontWeight: 500 }}>{formatArr(c, "", "$0")}</span> in {w}
                </span>
              ))}
            </div>
            {data.renewals.slice(0, 4).map(r => {
              const days = daysUntil(r.renewalMs, nowMs) ?? 0;
              return (
                <span key={r.accountName} className="row between text-xs" style={{ gap: 8 }}>
                  <span className="truncate">{r.accountName}</span>
                  <span className="muted" style={{ flexShrink: 0 }}>
                    {days <= 0 ? "today" : `in ${days}d`} · <span className="mono">{formatArr(r.arrCents)}</span>
                  </span>
                </span>
              );
            })}
          </div>
        )}
      </div>
    </Card>
  );
}

function DealRow({ d, canManage, busy, onUnlink }: { d: DealView; canManage: boolean; busy: boolean; onUnlink: () => void }) {
  const tone = KIND_TONE[d.kind];
  return (
    <li className="row gap-2" style={{ alignItems: "flex-start" }}>
      <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
        <span className="row gap-2 center" style={{ minWidth: 0 }}>
          {d.url ? (
            <a href={d.url} target="_blank" rel="noopener noreferrer" className="text-sm truncate" style={{ color: "inherit" }}>{d.name}</a>
          ) : <span className="text-sm truncate">{d.name}</span>}
          {d.isRenewal && <span className="text-2xs muted" style={{ flexShrink: 0 }}>Renewal</span>}
        </span>
        <span className="row gap-2 center text-xs muted" style={{ flexWrap: "wrap" }}>
          <span style={{ padding: "1px 7px", borderRadius: 999, background: tone.bg, color: tone.fg, fontWeight: 500 }}>{KIND_LABEL[d.kind]}</span>
          {d.stage && d.stage !== KIND_LABEL[d.kind] && <span>{d.stage}</span>}
          {d.closeDate && <span>· closes {shortDate(d.closeDate)}</span>}
          {d.source === "salesforce" && <span>· from Salesforce</span>}
        </span>
      </div>
      <span className="mono text-sm" style={{ fontWeight: 500, flexShrink: 0 }}>{formatArr(d.amountCents, "", "$0")}</span>
      {canManage && (
        <button type="button" className="icon-btn" aria-label={`Unlink ${d.name}`} disabled={busy} onClick={onUnlink}
          style={{ flexShrink: 0, padding: 4, background: "none", border: 0, cursor: "pointer", color: "var(--mute-2)" }}>
          <Ic.x style={{ width: 11, height: 11 }} />
        </button>
      )}
    </li>
  );
}
