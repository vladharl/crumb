import type { ReactNode } from "react";
import Link from "next/link";
import { Card, Pill } from "@crumb/ui";
import { formatArr } from "@/lib/priority";
import { OwnerPicker } from "./OwnerPicker";
import type { Area } from "@/lib/areas";
import s from "./areas.module.css";

export type ViewKey = "nested" | "org" | "radial";
export const VIEWS: Array<{ key: ViewKey; label: string }> = [
  { key: "nested", label: "Tree" },
  { key: "org", label: "Org chart" },
  { key: "radial", label: "Radial" },
];

export type ViewProps = { areas: Area[]; href: (area: string) => string; picked?: string };

const COL_LABEL: Record<string, string> = { now: "Now", next: "Next", later: "Later" };
export const money = (c: number) => formatArr(c, "", "$0");
export const pct = (x: number) => `${Math.round(x * 100)}%`;
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** A node's request count: "4 open", or "4 requests" under a status filter. */
export const count = (n: number, filtered?: boolean) => (filtered ? plural(n, "request") : `${n} open`);

export function iniPill(i: { status: string; column: string | null }) {
  if (i.status === "shipped") return <Pill variant="green">Shipped</Pill>;
  if (i.status === "parked") return <Pill variant="muted">Set aside</Pill>;
  if (i.status === "in_progress" || i.column === "now") return <Pill variant="accent">Now</Pill>;
  return <Pill variant="ghost">{COL_LABEL[i.column ?? ""] ?? "Unscheduled"}</Pill>;
}

// Coverage tone: how much of the ARR asking here has a plan.
export function tone(a: Area): "gap" | "partial" | "covered" | "quiet" {
  if (a.open === 0) return "quiet";
  if (a.coverage >= 0.75) return "covered";
  if (a.coverage >= 0.35) return "partial";
  return "gap";
}

// ─── Shared: the picked area's detail ──────────────────────────
/** owners: the teammates to pick from, when the viewer may set the owner. */
export function AreaDetail({ area: a, close, filtered, owners, summary }: { area: Area; close: string; filtered?: boolean; owners?: Array<{ id: string; name: string }>; summary?: ReactNode }) {
  return (
    <Card className={s.detail}>
      <div className="card-body col gap-4">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <h2 className="serif" style={{ fontSize: "var(--fs-xl)", margin: 0 }}>{a.label}{a.depth > 0 && <span className="text-xs muted" style={{ marginLeft: 8, fontFamily: "var(--font-body)", fontWeight: 400 }}>{a.path.split(" / ").slice(0, -1).join(" / ")}</span>}</h2>
          <Link href={close} scroll={false} className="text-xs muted" aria-label="Close">Close</Link>
        </div>
        <div className="row gap-2 center text-sm">
          <span className="muted">Owner</span>
          {owners ? <OwnerPicker areaId={a.name} ownerId={a.ownerId} members={owners} /> : <span>{a.owner ?? "No owner"}</span>}
        </div>
        <dl className={s.stats}>
          <div><dt>{filtered ? "Requests" : "Open"}</dt><dd>{a.open}</dd></div>
          <div><dt>ARR asking</dt><dd>{money(a.arrCents)}</dd></div>
          <div><dt>Planned</dt><dd>{pct(a.coverage)}</dd></div>
          <div><dt>Shipped 90d</dt><dd>{a.shipped90}</dd></div>
        </dl>
        {summary}
        {a.initiatives.length > 0 && (
          <section className="col gap-2">
            <h3 className="eyebrow">Roadmap</h3>
            {a.initiatives.map((i) => (
              <Link key={i.id} href={`/initiatives/${i.id}`} className={s.detailRow}>
                {iniPill(i)}
                <span className={s.leafName}>{i.name}</span>
                {i.open > 0 && <span className="text-xs muted">{i.open} · {money(i.arrCents)}</span>}
              </Link>
            ))}
          </section>
        )}
        {a.unplanned.length > 0 && (
          <section className="col gap-2">
            <h3 className="eyebrow">Not planned</h3>
            {a.unplanned.map((r) => (
              <Link key={r.shortId} href={`/thread/${r.shortId}`} className={`${s.detailRow} ${s.detailAsk}`}>
                <span>{r.title}</span>
                <span className="text-xs muted">{r.account} · {money(r.arrCents)}{r.answered ? "" : " · no reply yet"}</span>
              </Link>
            ))}
          </section>
        )}
      </div>
    </Card>
  );
}
