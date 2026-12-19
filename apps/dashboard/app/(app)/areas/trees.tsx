import Link from "next/link";
import { Card, Pill } from "@crumb/ui";
import type { Area, AreaInitiative, Theme } from "@/lib/areas";
import { count, iniPill, money, pct, plural, tone } from "./views";
import { ZoomCanvas } from "./ZoomCanvas";
import s from "./areas.module.css";

// The product map as a tree: theme → area → roadmap.

export type { SizeBy } from "@/lib/areas-url";
import type { SizeBy } from "@/lib/areas-url";
export type TreeProps = { themes: Theme[]; root: string; href: (name: string) => string; picked?: string; by: SizeBy; filtered?: boolean };

// The headline number for a node, by the chosen measure; the other one follows.
const measure = (a: Area, by: SizeBy, f?: boolean) => (by === "arr" ? `${money(a.arrCents)} · ${count(a.open, f)}` : `${count(a.open, f)} · ${money(a.arrCents)}`);

const short = (name: string) => name.replace(/^[^:]+:\s*/, "");
const active = (i: AreaInitiative) => i.status !== "shipped" && i.status !== "parked";

function Node({ a, href, picked, kind, by, f }: { a: Area; href: TreeProps["href"]; picked?: string; kind: "theme" | "area"; by: SizeBy; f?: boolean }) {
  return (
    <Link href={href(a.name)} scroll={false} className={`${s.treeNode} ${kind === "theme" ? s.themeNode : ""} ${s[tone(a)]}`}
      aria-current={picked === a.name ? "true" : undefined}>
      <span className={s.nodeName}>{kind === "theme" ? a.theme : a.label}</span>
      <span className="text-xs muted">{measure(a, by, f)}</span>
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
          <Link href={href(a.name)} scroll={false} className={`${s.leaf} ${s.leafGap}`}>
            <Pill variant="rust">{a.unplanned.length}</Pill>
            <span className={s.leafName}>not planned · {money(a.unplannedArrCents)}</span>
          </Link>
        </li>
      )}
    </ul>
  );
}

function Root({ themes, root, f }: { themes: Theme[]; root: string; f?: boolean }) {
  const open = themes.reduce((n, t) => n + t.open, 0);
  const areas = themes.reduce((n, t) => n + t.areas.length, 0);
  return (
    <div className={s.treeRoot}>
      <span className="serif" style={{ fontSize: "var(--fs-lg)" }}>{root}</span>
      <span className="text-xs muted">{plural(themes.length, "theme")} · {plural(areas, "area")} · {count(open, f)}</span>
    </div>
  );
}

// ─── 1. Nested: the sideways tree, one level deeper ─────────────
export function NestedView({ themes, root, href, picked, by, filtered: f }: TreeProps) {
  return (
    <div className={s.tree}>
      <Root themes={themes} root={root} f={f} />
      <div className={s.treeRow}>
        {themes.map((t) => (
          <div key={t.name} className={`${s.treeBranch} ${s.themeBranch}`}>
            <Node a={t} href={href} picked={picked} kind="theme" by={by} f={f} />
            <div className={s.subRow}>
              {t.areas.map((a) => (
                <div key={a.name} className={s.treeBranch}>
                  <Node a={a} href={href} picked={picked} kind="area" by={by} f={f} />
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
export function OrgView({ themes, root, href, picked, by, filtered: f }: TreeProps) {
  return (
    <div className={s.org}>
      <div className={s.orgTop}><Root themes={themes} root={root} f={f} /></div>
      <div className={s.orgRow}>
        {themes.map((t) => (
          <div key={t.name} className={s.orgCol}>
            <Node a={t} href={href} picked={picked} kind="theme" by={by} f={f} />
            <div className={s.orgStack}>
              {t.areas.map((a) => (
                <Link key={a.name} href={href(a.name)} scroll={false} className={`${s.orgCard} ${s[tone(a)]}`} aria-current={picked === a.name ? "true" : undefined}>
                  <span className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                    <span className={s.nodeName}>{a.label}</span>
                    <span className="text-xs muted">{by === "arr" ? money(a.arrCents) : count(a.open, f)}</span>
                  </span>
                  {a.initiatives.filter(active).map((i) => (
                    <span key={i.id} className={s.orgLine}>{iniPill(i)}<span>{short(i.name)}</span></span>
                  ))}
                  {a.unplanned.length > 0 && (
                    <span className={`${s.orgLine} ${s.gapText}`}>{a.unplanned.length} not planned · {money(a.unplannedArrCents)}</span>
                  )}
                  {!f && a.open === 0 && a.initiatives.some((i) => i.status === "shipped") && (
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

// ─── 3. Radial: root in the middle, themes, then areas ──────────
export function RadialView({ themes, root, href, picked, by, filtered: f }: TreeProps) {
  const W = 960, H = 640, cx = W / 2, cy = H / 2, r1 = 130, r2 = 250;
  const areas = themes.flatMap((t) => t.areas.map((a) => ({ a, t })));
  const val = (a: Area) => (by === "arr" ? a.arrCents : a.open);
  const maxV = Math.max(1, ...areas.map(({ a }) => val(a)));
  const n = areas.length;
  const angleOf = (k: number) => -Math.PI / 2 + ((k + 0.5) / n) * Math.PI * 2;
  const pos = (ang: number, r: number) => ({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
  const size = (a: Area) => 7 + 15 * Math.sqrt(Math.min(1, val(a) / maxV));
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
    <Card className={s.radialCard}>
      <ZoomCanvas width={W} height={H} focus={picked ?? null} label="Product map chart">
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className={s.gaps} role="img" aria-label={`Product areas grouped by theme, sized by ${by === "arr" ? "ARR asking" : f ? "requests" : "open requests"}`}>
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
                <Link href={href(t.name)} scroll={false} aria-label={`${t.theme}: ${money(t.arrCents)}, ${pct(t.coverage)} planned`}>
                  <circle cx={tp.x} cy={tp.y} r={size(t) * 0.9 + 6} className={`${s.bubble} ${s.radBubble} ${s[tone(t)]}`} data-picked={picked === t.name || undefined} data-node={t.name} />
                </Link>
                <text x={tp.x} y={tp.y - size(t) * 0.9 - 12} textAnchor="middle" className={s.radTheme}>{t.theme}</text>
                {kids.map(({ a, ang: aa }) => {
                  const p = pos(aa, r2), r = size(a), right = Math.cos(aa) >= 0;
                  const lp = pos(aa, r2 + r + 8);
                  const sin = Math.sin(aa);
                  if (sin < -0.5) lp.y -= 14; else if (sin > 0.5) lp.y += 12;
                  return (
                    <g key={a.name}>
                      <Link href={href(a.name)} scroll={false} aria-label={`${a.label}: ${money(a.arrCents)}, ${pct(a.coverage)} planned`}>
                        <circle cx={p.x} cy={p.y} r={r} className={`${s.bubble} ${s.radBubble} ${s[tone(a)]}`} data-picked={picked === a.name || undefined} data-node={a.name} />
                      </Link>
                      <text x={lp.x} y={lp.y - 2} textAnchor={Math.abs(Math.cos(aa)) < 0.2 ? "middle" : right ? "start" : "end"} className={s.bubbleLabel}>{a.label}</text>
                      <text x={lp.x} y={lp.y + 12} textAnchor={Math.abs(Math.cos(aa)) < 0.2 ? "middle" : right ? "start" : "end"} className={s.gapTick}>
                        {a.open > 0 ? `${by === "arr" ? money(a.arrCents) : count(a.open, f)} · ${pct(a.coverage)} planned` : "shipped"}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </ZoomCanvas>
    </Card>
  );
}
