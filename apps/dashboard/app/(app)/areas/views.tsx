import Link from "next/link";
import { Card, Pill } from "@crumb/ui";
import { formatArr } from "@/lib/priority";
import { STAGES, type Area, type Stage } from "@/lib/areas";
import s from "./areas.module.css";

export type ViewKey = "tree" | "matrix" | "gaps" | "tiles" | "pulse";
export const VIEWS: Array<{ key: ViewKey; label: string }> = [
  { key: "tree", label: "Tree" },
  { key: "matrix", label: "Matrix" },
  { key: "gaps", label: "Gaps" },
  { key: "tiles", label: "Tiles" },
  { key: "pulse", label: "Pulse" },
];

type ViewProps = { areas: Area[]; href: (area: string) => string; picked?: string };

const STAGE_LABEL: Record<Stage, string> = { unplanned: "Not planned", later: "Later", next: "Next", now: "Now", shipped: "Shipped" };
const COL_LABEL: Record<string, string> = { now: "Now", next: "Next", later: "Later" };
const money = (c: number) => formatArr(c, "", "$0");
const pct = (x: number) => `${Math.round(x * 100)}%`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

function iniPill(i: { status: string; column: string | null }) {
  if (i.status === "shipped") return <Pill variant="green">Shipped</Pill>;
  if (i.status === "parked") return <Pill variant="muted">Parked</Pill>;
  if (i.status === "in_progress" || i.column === "now") return <Pill variant="accent">Now</Pill>;
  return <Pill variant="ghost">{COL_LABEL[i.column ?? ""] ?? "Unscheduled"}</Pill>;
}

// Coverage tone: how much of the ARR asking here has a plan.
function tone(a: Area): "gap" | "partial" | "covered" | "quiet" {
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
              <span className={s.nodeName}>{a.name}</span>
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

// ─── 2. Matrix: area × stage ───────────────────────────────────
export function MatrixView({ areas, href, picked }: ViewProps) {
  const max = Math.max(1, ...areas.flatMap((a) => STAGES.map((st) => a.stages[st].arrCents)));
  return (
    <Card>
      <div className={s.matrixWrap}>
        <table className={s.matrix}>
          <thead>
            <tr><th scope="col">Area</th>{STAGES.map((st) => <th key={st} scope="col">{STAGE_LABEL[st]}</th>)}</tr>
          </thead>
          <tbody>
            {areas.map((a) => (
              <tr key={a.name} aria-current={picked === a.name ? "true" : undefined}>
                <th scope="row"><Link href={href(a.name)}>{a.name}</Link></th>
                {STAGES.map((st) => {
                  const c = a.stages[st];
                  const heat = c.n ? 0.12 + 0.88 * Math.sqrt(c.arrCents / max) : 0;
                  return (
                    <td key={st} className={s[`cell_${st}`]} style={{ ["--heat" as string]: heat }}>
                      {c.n > 0 && (
                        <Link href={href(a.name)} className={s.cell}>
                          <strong>{c.n}</strong>
                          <span>{money(c.arrCents)}</span>
                        </Link>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ─── 3. Gaps: demand vs. coverage ──────────────────────────────
export function GapsView({ areas, href, picked }: ViewProps) {
  const w = 900, h = 460, pad = { l: 56, r: 28, t: 24, b: 44 }, inset = 36;
  const pts = areas.filter((a) => a.open > 0);
  const maxArr = Math.max(1, ...pts.map((a) => a.arrCents));
  const maxOpen = Math.max(1, ...pts.map((a) => a.open));
  const x0 = pad.l + inset, x1 = w - pad.r - inset, y0 = pad.t + inset, y1 = h - pad.b - inset;
  const x = (c: number) => x0 + Math.sqrt(c / maxArr) * (x1 - x0);
  const y = (cov: number) => y0 + (1 - cov) * (y1 - y0);
  const midX = x(maxArr / 4), midY = y(0.5);

  // Bubbles, then labels placed greedily so none overlap a bubble or another label.
  const dots = pts.map((a) => ({ a, cx: x(a.arrCents), cy: y(a.coverage), r: 8 + 16 * Math.sqrt(a.open / maxOpen) }));
  type Box = { x: number; y: number; w: number; h: number };
  const hit = (p: Box, q: Box) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
  const taken: Box[] = dots.map((d) => ({ x: d.cx - d.r, y: d.cy - d.r, w: 2 * d.r, h: 2 * d.r }));
  const labels = dots.map((d) => {
    const lw = d.a.name.length * 7.2 + 4, lh = 16;
    const tries: Array<[number, number, "start" | "end" | "middle"]> = [
      [d.cx + d.r + 6, d.cy + 4, "start"], [d.cx - d.r - 6, d.cy + 4, "end"],
      [d.cx, d.cy + d.r + 15, "middle"], [d.cx, d.cy - d.r - 6, "middle"],
      [d.cx + d.r + 6, d.cy + 20, "start"], [d.cx - d.r - 6, d.cy - 12, "end"],
    ];
    const box = ([tx, ty, an]: [number, number, string]): Box =>
      ({ x: an === "start" ? tx : an === "end" ? tx - lw : tx - lw / 2, y: ty - 12, w: lw, h: lh });
    const pick = tries.find((t) => { const bx = box(t); return bx.x >= pad.l && bx.x + bx.w <= w - pad.r && !taken.some((o) => hit(o, bx)); }) ?? tries[0]!;
    taken.push(box(pick));
    return { name: d.a.name, tx: pick[0], ty: pick[1], anchor: pick[2] };
  });

  return (
    <Card>
      <div className="card-body">
        <svg viewBox={`0 0 ${w} ${h}`} width="100%" className={s.gaps} role="img" aria-label="Product areas by ARR asking and share planned">
          <rect x={midX} y={midY} width={w - pad.r - midX} height={h - pad.b - midY} className={s.gapZone} />
          <line x1={pad.l} x2={w - pad.r} y1={midY} y2={midY} className={s.gapAxis} strokeDasharray="3 5" />
          <line x1={midX} x2={midX} y1={pad.t} y2={h - pad.b} className={s.gapAxis} strokeDasharray="3 5" />
          <line x1={pad.l} x2={w - pad.r} y1={h - pad.b} y2={h - pad.b} className={s.gapAxis} />
          <line x1={pad.l} x2={pad.l} y1={pad.t} y2={h - pad.b} className={s.gapAxis} />
          <text x={w - pad.r - 8} y={midY + 18} textAnchor="end" className={s.gapZoneLabel}>Needs a plan</text>
          <text x={(w + pad.l) / 2} y={h - 12} textAnchor="middle" className={s.gapTick}>ARR asking →</text>
          <text x={14} y={(h - pad.b + pad.t) / 2} textAnchor="middle" className={s.gapTick} transform={`rotate(-90 14 ${(h - pad.b + pad.t) / 2})`}>Planned →</text>
          <text x={pad.l - 8} y={y(1) + 4} textAnchor="end" className={s.gapTick}>100%</text>
          <text x={pad.l - 8} y={y(0) + 4} textAnchor="end" className={s.gapTick}>0%</text>
          <text x={x(maxArr)} y={h - pad.b + 16} textAnchor="middle" className={s.gapTick}>{money(maxArr)}</text>
          {dots.map(({ a, cx, cy, r }) => (
            <Link key={a.name} href={href(a.name)} aria-label={`${a.name}: ${money(a.arrCents)} asking, ${pct(a.coverage)} planned`}>
              <circle cx={cx} cy={cy} r={r} className={`${s.bubble} ${s[tone(a)]}`} data-picked={picked === a.name || undefined} />
            </Link>
          ))}
          {labels.map((l) => <text key={l.name} x={l.tx} y={l.ty} textAnchor={l.anchor} className={s.bubbleLabel}>{l.name}</text>)}
        </svg>
      </div>
    </Card>
  );
}

// ─── 4. Tiles: treemap sized by ARR asking ─────────────────────
type Rect = { x: number; y: number; w: number; h: number };
function squarify<T>(items: Array<{ v: number; d: T }>, box: Rect): Array<Rect & { d: T }> {
  const out: Array<Rect & { d: T }> = [];
  const total = items.reduce((t, i) => t + i.v, 0) || 1;
  const scale = (box.w * box.h) / total;
  let rest = items.map((i) => ({ ...i, a: i.v * scale }));
  let r = { ...box };
  const worst = (row: typeof rest, side: number) => {
    const sum = row.reduce((t, i) => t + i.a, 0);
    const mx = Math.max(...row.map((i) => i.a)), mn = Math.min(...row.map((i) => i.a));
    return Math.max((side * side * mx) / (sum * sum), (sum * sum) / (side * side * mn));
  };
  while (rest.length) {
    const side = Math.min(r.w, r.h);
    let row = [rest[0]!];
    let k = 1;
    while (k < rest.length && worst([...row, rest[k]!], side) <= worst(row, side)) { row = [...row, rest[k]!]; k++; }
    const sum = row.reduce((t, i) => t + i.a, 0);
    if (r.w >= r.h) {
      const cw = sum / r.h; let yy = r.y;
      for (const i of row) { const hh = i.a / cw; out.push({ x: r.x, y: yy, w: cw, h: hh, d: i.d }); yy += hh; }
      r = { x: r.x + cw, y: r.y, w: r.w - cw, h: r.h };
    } else {
      const rh = sum / r.w; let xx = r.x;
      for (const i of row) { const ww = i.a / rh; out.push({ x: xx, y: r.y, w: ww, h: rh, d: i.d }); xx += ww; }
      r = { x: r.x, y: r.y + rh, w: r.w, h: r.h - rh };
    }
    rest = rest.slice(k);
  }
  return out;
}

export function TilesView({ areas, href, picked }: ViewProps) {
  const W = 100, H = 56;
  const pts = areas.filter((a) => a.open > 0);
  const tiles = squarify(pts.map((a) => ({ v: Math.max(a.arrCents, 1_000_000), d: a })), { x: 0, y: 0, w: W, h: H });
  return (
    <div className={s.tiles} style={{ aspectRatio: `${W} / ${H}` }}>
      {tiles.map(({ x, y, w, h, d: a }) => (
        <Link key={a.name} href={href(a.name)} className={`${s.tile} ${s[tone(a)]}`} aria-current={picked === a.name ? "true" : undefined}
          style={{ left: `${x}%`, top: `${(y / H) * 100}%`, width: `${w}%`, height: `${(h / H) * 100}%` }}>
          <span className={s.tileFill} style={{ height: pct(a.coverage) }} />
          <span className={s.tileText}>
            <span className={s.nodeName}>{a.name}</span>
            <span className="text-xs">{money(a.arrCents)} · {a.open} open</span>
            <span className="text-xs">{pct(a.coverage)} planned</span>
          </span>
        </Link>
      ))}
    </div>
  );
}

// ─── 5. Pulse: ranked list with trend ──────────────────────────
function Spark({ v }: { v: number[] }) {
  const w = 96, h = 24, max = Math.max(1, ...v);
  const d = v.map((n, i) => `${i ? "L" : "M"}${((i / (v.length - 1)) * (w - 4) + 2).toFixed(1)},${(h - 3 - (n / max) * (h - 6)).toFixed(1)}`).join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-label={`Requests per week: ${v.join(", ")}`} role="img">
      <path d={d} fill="none" stroke="var(--brown-65)" strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

export function PulseView({ areas, href, picked }: ViewProps) {
  return (
    <Card>
      <div className={s.matrixWrap}>
        <table className={s.pulse}>
          <thead>
            <tr>
              <th scope="col">Area</th><th scope="col">8 weeks</th><th scope="col" className={s.num}>Open</th>
              <th scope="col" className={s.num}>ARR</th><th scope="col" className={s.num}>Unanswered</th>
              <th scope="col">Next up</th><th scope="col" className={s.num}>Not planned</th>
            </tr>
          </thead>
          <tbody>
            {areas.map((a) => {
              const next = a.initiatives.find((i) => i.status !== "shipped" && i.status !== "parked");
              return (
                <tr key={a.name} aria-current={picked === a.name ? "true" : undefined}>
                  <th scope="row"><Link href={href(a.name)}>{a.name}</Link></th>
                  <td><Spark v={a.trend} /></td>
                  <td className={s.num}>{a.open}{a.newRecent > 0 && <span className={s.newBadge} title="New in the last 14 days">+{a.newRecent}</span>}</td>
                  <td className={s.num}>{money(a.arrCents)}</td>
                  <td className={s.num}>{a.unanswered || ""}</td>
                  <td>{next ? <Link href={`/initiatives/${next.id}`} className={s.leaf}>{iniPill(next)}<span className={s.leafName}>{next.name.replace(/^[^:]+:\s*/, "")}</span></Link> : <span className="muted-2">—</span>}</td>
                  <td className={s.num}>{a.unplanned.length > 0 ? <span className={s.gapText}>{money(a.unplannedArrCents)}</span> : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ─── Shared: the picked area's detail ──────────────────────────
export function AreaDetail({ area: a, close }: { area: Area; close: string }) {
  return (
    <Card className={s.detail}>
      <div className="card-body col gap-4">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <h2 className="serif" style={{ fontSize: "var(--fs-xl)", margin: 0 }}>{a.name}</h2>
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
