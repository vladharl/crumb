import Link from "next/link";
import { Card, Pill } from "@crumb/ui";
import type { Area, AreaInitiative, Theme } from "@/lib/areas";
import { iniPill, money, pct, plural, tone } from "./views";
import s from "./areas.module.css";

// Round 2: tree views with a theme layer. Theme → area → roadmap.

export type TreeProps = { themes: Theme[]; root: string; href: (name: string) => string; picked?: string };

const short = (name: string) => name.replace(/^[^:]+:\s*/, "");
const active = (i: AreaInitiative) => i.status !== "shipped" && i.status !== "parked";

function Node({ a, href, picked, kind }: { a: Area; href: TreeProps["href"]; picked?: string; kind: "theme" | "area" }) {
  return (
    <Link href={href(a.name)} className={`${s.treeNode} ${kind === "theme" ? s.themeNode : ""} ${s[tone(a)]}`}
      aria-current={picked === a.name ? "true" : undefined}>
      <span className={s.nodeName}>{kind === "theme" ? a.theme : a.label}</span>
      <span className="text-xs muted">{a.open} open · {money(a.arrCents)}</span>
      <span className={s.coverBar}><span style={{ width: pct(a.coverage) }} /></span>
    </Link>
  );
}

function Leaves({ a, href }: { a: Area; href: TreeProps["href"] }) {
  return (
    <ul className={s.treeLeaves}>
      {a.initiatives.map((i) => (
        <li key={i.id}>
          <Link href={`/initiatives/${i.id}`} className={s.leaf}>{iniPill(i)}<span className={s.leafName}>{short(i.name)}</span></Link>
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
  );
}

function Root({ themes, root }: { themes: Theme[]; root: string }) {
  const open = themes.reduce((n, t) => n + t.open, 0);
  const areas = themes.reduce((n, t) => n + t.areas.length, 0);
  return (
    <div className={s.treeRoot}>
      <span className="serif" style={{ fontSize: "var(--fs-lg)" }}>{root}</span>
      <span className="text-xs muted">{plural(themes.length, "theme")} · {plural(areas, "area")} · {open} open</span>
    </div>
  );
}

// ─── 1. Nested: the sideways tree, one level deeper ─────────────
export function NestedView({ themes, root, href, picked }: TreeProps) {
  return (
    <div className={s.tree}>
      <Root themes={themes} root={root} />
      <div className={s.treeRow}>
        {themes.map((t) => (
          <div key={t.name} className={`${s.treeBranch} ${s.themeBranch}`}>
            <Node a={t} href={href} picked={picked} kind="theme" />
            <div className={s.subRow}>
              {t.areas.map((a) => (
                <div key={a.name} className={s.treeBranch}>
                  <Node a={a} href={href} picked={picked} kind="area" />
                  <Leaves a={a} href={href} />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── 2. Org chart: top-down, themes across, areas stacked ───────
export function OrgView({ themes, root, href, picked }: TreeProps) {
  return (
    <div className={s.org}>
      <div className={s.orgTop}><Root themes={themes} root={root} /></div>
      <div className={s.orgRow}>
        {themes.map((t) => (
          <div key={t.name} className={s.orgCol}>
            <Node a={t} href={href} picked={picked} kind="theme" />
            <div className={s.orgStack}>
              {t.areas.map((a) => (
                <Link key={a.name} href={href(a.name)} className={`${s.orgCard} ${s[tone(a)]}`} aria-current={picked === a.name ? "true" : undefined}>
                  <span className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                    <span className={s.nodeName}>{a.label}</span>
                    <span className="text-xs muted">{money(a.arrCents)}</span>
                  </span>
                  {a.initiatives.filter(active).map((i) => (
                    <span key={i.id} className={s.orgLine}>{iniPill(i)}<span>{short(i.name)}</span></span>
                  ))}
                  {a.unplanned.length > 0 && (
                    <span className={`${s.orgLine} ${s.gapText}`}>{a.unplanned.length} not planned · {money(a.unplannedArrCents)}</span>
                  )}
                  {a.open === 0 && a.initiatives.some((i) => i.status === "shipped") && (
                    <span className={s.orgLine}><Pill variant="green">Shipped</Pill><span className={s.leafName}>{short(a.initiatives[0]!.name)}</span></span>
                  )}
                </Link>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── 3. Outline: a collapsible tree with rollups on every level ─
function OutlineRow({ depth, name, href, a, current }: { depth: number; name: React.ReactNode; href?: string; a?: Area; current?: boolean }) {
  return (
    <span className={s.outRow} style={{ ["--depth" as string]: depth }} aria-current={current ? "true" : undefined}>
      <span className={s.outName}>{href ? <Link href={href}>{name}</Link> : name}</span>
      {a ? (
        <>
          <span className={s.num}>{a.open}</span>
          <span className={s.num}>{money(a.arrCents)}</span>
          <span className={`${s.outBar} ${s[tone(a)]}`}><span className={s.coverBar}><span style={{ width: pct(a.coverage) }} /></span><span className="text-xs muted">{pct(a.coverage)}</span></span>
          <span className={s.num}>{a.unplannedArrCents > 0 ? <span className={s.gapText}>{money(a.unplannedArrCents)}</span> : ""}</span>
        </>
      ) : <><span /><span /><span /><span /></>}
    </span>
  );
}

export function OutlineView({ themes, href, picked }: TreeProps) {
  return (
    <Card>
      <div className={s.outline}>
        <div className={`${s.outRow} ${s.outHead}`}>
          <span>Theme / area</span><span className={s.num}>Open</span><span className={s.num}>ARR</span><span>Planned</span><span className={s.num}>Not planned</span>
        </div>
        {themes.map((t) => (
          <details key={t.name} open>
            <summary><OutlineRow depth={0} name={<strong>{t.theme}</strong>} href={href(t.name)} a={t} current={picked === t.name} /></summary>
            {t.areas.map((a) => (
              <details key={a.name} open={picked === a.name}>
                <summary><OutlineRow depth={1} name={a.label} href={href(a.name)} a={a} current={picked === a.name} /></summary>
                {a.initiatives.map((i) => (
                  <OutlineRow key={i.id} depth={2} name={<span className="row gap-2">{iniPill(i)}{short(i.name)}</span>} href={`/initiatives/${i.id}`} />
                ))}
                {a.unplanned.map((r) => (
                  <OutlineRow key={r.shortId} depth={2} name={<span className="row gap-2"><Pill variant="rust">Not planned</Pill>{r.title}<span className="text-xs muted">{r.account}</span></span>} href={`/thread/${r.shortId}`} />
                ))}
              </details>
            ))}
          </details>
        ))}
      </div>
    </Card>
  );
}

// ─── 4. Radial: root in the middle, themes, then areas ──────────
export function RadialView({ themes, root, href, picked }: TreeProps) {
  const W = 960, H = 640, cx = W / 2, cy = H / 2, r1 = 130, r2 = 250;
  const areas = themes.flatMap((t) => t.areas.map((a) => ({ a, t })));
  const maxArr = Math.max(1, ...areas.map(({ a }) => a.arrCents));
  const n = areas.length;
  const angleOf = (k: number) => -Math.PI / 2 + ((k + 0.5) / n) * Math.PI * 2;
  const pos = (ang: number, r: number) => ({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
  const size = (c: number) => 7 + 15 * Math.sqrt(c / maxArr);
  let k = 0;
  const placed = themes.map((t) => {
    const kids = t.areas.map((a) => ({ a, ang: angleOf(k++) }));
    const ang = kids.length ? (kids[0]!.ang + kids[kids.length - 1]!.ang) / 2 : 0;
    return { t, ang, kids };
  });
  const curve = (p: { x: number; y: number }, q: { x: number; y: number }) => {
    const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    const c = { x: cx + (m.x - cx) * 1.15, y: cy + (m.y - cy) * 1.15 };
    return `M${p.x.toFixed(1)},${p.y.toFixed(1)} Q${c.x.toFixed(1)},${c.y.toFixed(1)} ${q.x.toFixed(1)},${q.y.toFixed(1)}`;
  };
  return (
    <Card>
      <div className="card-body">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" className={s.gaps} role="img" aria-label="Product areas grouped by theme, sized by ARR asking">
          {placed.map(({ t, ang, kids }) => {
            const tp = pos(ang, r1);
            return (
              <g key={t.name}>
                <path d={curve({ x: cx, y: cy }, tp)} className={s.radLink} />
                {kids.map(({ a, ang: aa }) => <path key={a.name} d={curve(tp, pos(aa, r2))} className={s.radLink} />)}
              </g>
            );
          })}
          <circle cx={cx} cy={cy} r={34} fill="var(--text)" />
          <text x={cx} y={cy + 5} textAnchor="middle" className={s.radRoot}>{root}</text>
          {placed.map(({ t, ang, kids }) => {
            const tp = pos(ang, r1);
            return (
              <g key={t.name}>
                <Link href={href(t.name)} aria-label={`${t.theme}: ${money(t.arrCents)}, ${pct(t.coverage)} planned`}>
                  <circle cx={tp.x} cy={tp.y} r={size(t.arrCents) * 0.9 + 6} className={`${s.bubble} ${s.radBubble} ${s[tone(t)]}`} data-picked={picked === t.name || undefined} />
                </Link>
                <text x={tp.x} y={tp.y - size(t.arrCents) * 0.9 - 12} textAnchor="middle" className={s.radTheme}>{t.theme}</text>
                {kids.map(({ a, ang: aa }) => {
                  const p = pos(aa, r2), r = size(a.arrCents), right = Math.cos(aa) >= 0;
                  const lp = pos(aa, r2 + r + 8);
                  const sin = Math.sin(aa);
                  if (sin < -0.5) lp.y -= 14; else if (sin > 0.5) lp.y += 12;
                  return (
                    <g key={a.name}>
                      <Link href={href(a.name)} aria-label={`${a.label}: ${money(a.arrCents)}, ${pct(a.coverage)} planned`}>
                        <circle cx={p.x} cy={p.y} r={r} className={`${s.bubble} ${s.radBubble} ${s[tone(a)]}`} data-picked={picked === a.name || undefined} />
                      </Link>
                      <text x={lp.x} y={lp.y - 2} textAnchor={Math.abs(Math.cos(aa)) < 0.2 ? "middle" : right ? "start" : "end"} className={s.bubbleLabel}>{a.label}</text>
                      <text x={lp.x} y={lp.y + 12} textAnchor={Math.abs(Math.cos(aa)) < 0.2 ? "middle" : right ? "start" : "end"} className={s.gapTick}>
                        {a.open > 0 ? `${money(a.arrCents)} · ${pct(a.coverage)} planned` : "shipped"}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </div>
    </Card>
  );
}

// ─── 5. Icicle: every layer as a column, height = ARR asking ────
// Nested rows, so a theme is exactly as tall as its areas and an area as tall
// as its roadmap leaves. A leaf is at least one line tall.
type Leaf = { key: string; label: string; sub: string; h: number; href: string; cls: string };
export function IcicleView({ themes, href, picked }: TreeProps) {
  const total = themes.reduce((t, x) => t + x.areas.reduce((u, a) => u + a.arrCents, 0), 0) || 1;
  const scale = 640 / total, MIN = 46;
  const h = (c: number) => Math.max(MIN, Math.round(c * scale));
  const leavesOf = (a: Area): Leaf[] => {
    const out: Leaf[] = a.initiatives.filter(active).map((i) => ({
      key: i.id, label: short(i.name), h: h(i.arrCents), href: `/initiatives/${i.id}`,
      sub: `${i.column ? i.column[0]!.toUpperCase() + i.column.slice(1) : "Planned"} · ${money(i.arrCents)}`,
      cls: i.status === "in_progress" || i.column === "now" ? s.icNow! : s.icPlanned!,
    }));
    if (a.unplanned.length) out.push({ key: `${a.name}-gap`, label: `${a.unplanned.length} not planned`, sub: money(a.unplannedArrCents), h: h(a.unplannedArrCents), href: href(a.name), cls: s.icGap! });
    if (!out.length) out.push({ key: `${a.name}-done`, label: "Shipped", sub: a.initiatives.map((i) => short(i.name)).join(", "), h: MIN, href: href(a.name), cls: s.icShipped! });
    return out;
  };
  return (
    <div className={s.icicle}>
      <div className={s.icRow}><span className="eyebrow">Theme</span><span className="eyebrow">Area</span><span className="eyebrow">Roadmap</span></div>
      {themes.map((t) => (
        <div key={t.name} className={s.icRow}>
          <Link href={href(t.name)} className={`${s.icBlock} ${s[tone(t)]}`} aria-current={picked === t.name ? "true" : undefined}>
            <span className={s.icLabel}>{t.theme}</span><span className={s.icSub}>{money(t.arrCents)} · {t.open} open</span>
          </Link>
          <div className={s.icNest}>
            {t.areas.map((a) => (
              <div key={a.name} className={s.icRow2}>
                <Link href={href(a.name)} className={`${s.icBlock} ${s[tone(a)]}`} aria-current={picked === a.name ? "true" : undefined}>
                  <span className={s.icLabel}>{a.label}</span><span className={s.icSub}>{money(a.arrCents)} · {pct(a.coverage)} planned</span>
                </Link>
                <div className={s.icNest}>
                  {leavesOf(a).map((l) => (
                    <Link key={l.key} href={l.href} className={`${s.icBlock} ${l.cls}`} style={{ height: l.h }}>
                      <span className={s.icLabel}>{l.label}</span><span className={s.icSub}>{l.sub}</span>
                    </Link>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
