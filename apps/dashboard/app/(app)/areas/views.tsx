import Link from "next/link";
import { Card, Pill } from "@crumb/ui";
import { formatArr } from "@/lib/priority";
import type { Area } from "@/lib/areas";
import s from "./areas.module.css";

export type ViewKey = "tree" | "nested" | "org" | "outline" | "radial" | "icicle";
export const VIEWS: Array<{ key: ViewKey; label: string }> = [
  { key: "tree", label: "Tree 1" },
  { key: "nested", label: "Nested" },
  { key: "org", label: "Org chart" },
  { key: "outline", label: "Outline" },
  { key: "radial", label: "Radial" },
  { key: "icicle", label: "Icicle" },
];

export type ViewProps = { areas: Area[]; href: (area: string) => string; picked?: string };

const COL_LABEL: Record<string, string> = { now: "Now", next: "Next", later: "Later" };
export const money = (c: number) => formatArr(c, "", "$0");
export const pct = (x: number) => `${Math.round(x * 100)}%`;
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function iniPill(i: { status: string; column: string | null }) {
  if (i.status === "shipped") return <Pill variant="green">Shipped</Pill>;
  if (i.status === "parked") return <Pill variant="muted">Parked</Pill>;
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

// ─── 1. Tree: the org chart ────────────────────────────────────
export function TreeView({ areas, href, picked, root }: ViewProps & { root: string }) {
  const open = areas.reduce((n, a) => n + a.open, 0);
  return (
    <div className={s.tree}>
      <div className={s.treeRoot}>
        <span className="serif" style={{ fontSize: "var(--fs-lg)" }}>{root}</span>
        <span className="text-xs muted">{plural(areas.length, "area")} · {plural(open, "open request")}</span>
      </div>
      <div className={s.treeRow}>
        {areas.map((a) => (
          <div key={a.name} className={s.treeBranch}>
            <Link href={href(a.name)} className={`${s.treeNode} ${s[tone(a)]}`} aria-current={picked === a.name ? "true" : undefined}>
              <span className={s.nodeName}>{a.label}</span>
              <span className="text-xs muted">{a.open} open · {money(a.arrCents)}</span>
              <span className={s.coverBar}><span style={{ width: pct(a.coverage) }} /></span>
            </Link>
            <ul className={s.treeLeaves}>
              {a.initiatives.map((i) => (
                <li key={i.id}>
                  <Link href={`/initiatives/${i.id}`} className={s.leaf}>
                    {iniPill(i)}
                    <span className={s.leafName}>{i.name.replace(/^[^:]+:\s*/, "")}</span>
                  </Link>
                </li>
              ))}
              {a.unplanned.length > 0 && (
                <li>
                  <Link href={href(a.name)} className={`${s.leaf} ${s.leafGap}`}>
                    <Pill variant="rust">{a.unplanned.length}</Pill>
                    <span className={s.leafName}>not planned · {money(a.unplannedArrCents)}</span>
                  </Link>
                </li>
              )}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Shared: the picked area's detail ──────────────────────────
export function AreaDetail({ area: a, close }: { area: Area; close: string }) {
  return (
    <Card className={s.detail}>
      <div className="card-body col gap-4">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <h2 className="serif" style={{ fontSize: "var(--fs-xl)", margin: 0 }}>{a.label}{a.theme !== a.label && <span className="text-xs muted" style={{ marginLeft: 8, fontFamily: "var(--font-body)", fontWeight: 400 }}>{a.theme}</span>}</h2>
          <Link href={close} className="text-xs muted" aria-label="Close">Close</Link>
        </div>
        <dl className={s.stats}>
          <div><dt>Open</dt><dd>{a.open}</dd></div>
          <div><dt>ARR asking</dt><dd>{money(a.arrCents)}</dd></div>
          <div><dt>Planned</dt><dd>{pct(a.coverage)}</dd></div>
          <div><dt>Shipped 90d</dt><dd>{a.shipped90}</dd></div>
        </dl>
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
