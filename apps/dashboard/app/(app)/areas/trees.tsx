import type { CSSProperties } from "react";
import Link from "next/link";
import { Card, Pill } from "@crumb/ui";
import type { Area, AreaInitiative, Theme } from "@/lib/areas";
import { count, iniPill, money, pct, plural, tone } from "./views";
import { ZoomCanvas } from "./ZoomCanvas";
import { RadialChart, type RadialNode } from "./RadialChart";
import s from "./areas.module.css";

// The product map as a tree: theme → area → sub-area → roadmap.

export type { SizeBy } from "@/lib/areas-url";
import type { SizeBy } from "@/lib/areas-url";
export type TreeProps = { themes: Theme[]; root: string; href: (name: string) => string; picked?: string; by: SizeBy; filtered?: boolean };

// The headline number for a node, by the chosen measure; the other one follows.
// The owner's first name follows the numbers, so the map shows who answers for each node.
const ownerTag = (a: Area) => (a.owner ? ` · ${a.owner.split(" ")[0]}` : "");
const measure = (a: Area, by: SizeBy, f?: boolean) => (by === "arr" ? `${money(a.arrCents)} · ${count(a.open, f)}` : `${count(a.open, f)} · ${money(a.arrCents)}`) + ownerTag(a);

/**
 * A name for the browser's view transition, so a node glides from its place
 * in one view to its place in the next (Tree to Org chart). A hash keeps it
 * a valid, unique CSS name whatever the area is called.
 */
const morph = (name: string): CSSProperties => {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) | 0;
  return { viewTransitionName: `map-${(h >>> 0).toString(36)}` } as CSSProperties;
};

const short = (name: string) => name.replace(/^[^:]+:\s*/, "");
const active = (i: AreaInitiative) => i.status !== "shipped" && i.status !== "parked";

function Node({ a, href, picked, kind, by, f }: { a: Area; href: TreeProps["href"]; picked?: string; kind: "theme" | "area" | "sub"; by: SizeBy; f?: boolean }) {
  return (
    <Link href={href(a.name)} scroll={false} className={`${s.treeNode} ${kind === "theme" ? s.themeNode : kind === "sub" ? s.subNode : ""} ${s[tone(a)]}`}
      aria-current={picked === a.name ? "true" : undefined} data-flip={a.name} style={morph(a.name)}>
      <span className={s.nodeName}>{kind === "theme" ? a.theme : a.label}</span>
      <span key={by} className={`text-xs muted ${s.swap}`}>{measure(a, by, f)}</span>
      <span className={s.coverBar}><span style={{ width: pct(a.coverage) }} /></span>
    </Link>
  );
}

/**
 * What sits on an area itself, apart from its sub-areas: the rollup counts a
 * sub-area's plans and asks on the area too, so they show once, on the sub-area.
 */
function ownPart(a: Area): Area {
  if (!a.subs.length) return a;
  const ini = new Set(a.subs.flatMap((x) => x.initiatives.map((i) => i.id)));
  const asks = new Set(a.subs.flatMap((x) => x.unplanned.map((r) => r.shortId)));
  const unplanned = a.unplanned.filter((r) => !asks.has(r.shortId));
  return { ...a, initiatives: a.initiatives.filter((i) => !ini.has(i.id)), unplanned, unplannedArrCents: a.ownUnplannedArrCents };
}

function Leaves({ a, href }: { a: Area; href: TreeProps["href"] }) {
  if (!a.initiatives.length && !a.unplanned.length) return null;
  return (
    <ul className={s.treeLeaves}>
      {a.initiatives.map((i) => (
        <li key={i.id}>
          <Link href={`/initiatives/${i.id}`} className={s.leaf} data-flip={`${a.name}#${i.id}`}>{iniPill(i)}<span className={s.leafName}>{short(i.name)}</span></Link>
        </li>
      ))}
      {a.unplanned.length > 0 && (
        <li>
          <Link href={href(a.name)} scroll={false} className={`${s.leaf} ${s.leafGap}`} data-flip={`${a.name}#gap`}>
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
  const subs = themes.reduce((n, t) => n + t.areas.reduce((m, a) => m + a.subs.length, 0), 0);
  return (
    <div className={s.treeRoot}>
      <span className="serif" style={{ fontSize: "var(--fs-lg)" }}>{root}</span>
      <span className="text-xs muted">{plural(themes.length, "area")} · {plural(areas + subs, "sub-area")} · {count(open, f)}</span>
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
                  {a.subs.length ? (
                    <div className={s.subStack}>
                      <Leaves a={ownPart(a)} href={href} />
                      <div className={s.subRow}>
                        {a.subs.map((x) => (
                          <div key={x.name} className={s.treeBranch}>
                            <Node a={x} href={href} picked={picked} kind="sub" by={by} f={f} />
                            <Leaves a={x} href={href} />
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : <Leaves a={a} href={href} />}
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
// An area card counts its whole branch; its lines show only what sits on it
// directly (ownPart), and its sub-areas stack under it with their own lines.
function OrgCard({ a, href, picked, by, f, sub }: { a: Area; href: TreeProps["href"]; picked?: string; by: SizeBy; f?: boolean; sub?: boolean }) {
  return (
    <Link href={href(a.name)} scroll={false} className={`${s.orgCard} ${sub ? s.orgSub : ""} ${s[tone(a)]}`} aria-current={picked === a.name ? "true" : undefined}
      data-flip={a.name} style={morph(a.name)}>
      <span className="row" style={{ justifyContent: "space-between", gap: 8 }}>
        <span className={s.nodeName}>{a.label}</span>
        <span key={by} className={`text-xs muted ${s.swap}`}>{by === "arr" ? money(a.arrCents) : count(a.open, f)}{ownerTag(a)}</span>
      </span>
      <span className={s.coverBar}><span style={{ width: pct(a.coverage) }} /></span>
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
  );
}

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
                <div key={a.name} className={s.orgGroup}>
                  <OrgCard a={ownPart(a)} href={href} picked={picked} by={by} f={f} />
                  {a.subs.length > 0 && (
                    <div className={s.orgStack}>
                      {a.subs.map((x) => <OrgCard key={x.name} a={x} href={href} picked={picked} by={by} f={f} sub />)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── 3. Radial: root in the middle, themes, then areas ──────────
// The server lays the chart out; RadialChart draws it and glides between layouts.
export function RadialView({ themes, root, href, picked, by, filtered: f }: TreeProps) {
  const W = 960, H = 640, cx = W / 2, cy = H / 2, r1 = 130, r2 = 250;
  const areas = themes.flatMap((t) => t.areas.map((a) => ({ a, t })));
  const val = (a: Area) => (by === "arr" ? a.arrCents : a.open);
  const maxV = Math.max(1, ...areas.map(({ a }) => val(a)));
  const n = areas.length;
  const angleOf = (k: number) => -Math.PI / 2 + ((k + 0.5) / n) * Math.PI * 2;
  const pos = (ang: number, r: number) => ({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
  const size = (a: Area) => 7 + 15 * Math.sqrt(Math.min(1, val(a) / maxV));
  const nodes: RadialNode[] = [];
  let k = 0;
  for (const t of themes) {
    const kids = t.areas.map((a) => ({ a, ang: angleOf(k++) }));
    const ang = kids.length ? (kids[0]!.ang + kids[kids.length - 1]!.ang) / 2 : 0;
    const tp = pos(ang, r1);
    nodes.push({
      key: t.name, kind: "theme", x: tp.x, y: tp.y, r: size(t) * 0.9 + 6, lx: tp.x, ly: tp.y, anchor: "middle",
      label: t.theme, href: href(t.name), aria: `${t.theme}: ${money(t.arrCents)}, ${pct(t.coverage)} planned`,
      tone: tone(t), picked: picked === t.name,
    });
    for (const { a, ang: aa } of kids) {
      const p = pos(aa, r2), r = size(a);
      const lp = pos(aa, r2 + r + 8);
      const sin = Math.sin(aa), cos = Math.cos(aa);
      if (sin < -0.5) lp.y -= 14; else if (sin > 0.5) lp.y += 12;
      nodes.push({
        key: a.name, kind: "area", parent: t.name, x: p.x, y: p.y, r, lx: lp.x, ly: lp.y,
        anchor: Math.abs(cos) < 0.2 ? "middle" : cos >= 0 ? "start" : "end",
        label: a.label,
        tick: a.open > 0 ? `${by === "arr" ? money(a.arrCents) : count(a.open, f)} · ${pct(a.coverage)} planned` : "shipped",
        href: href(a.name), aria: `${a.label}: ${money(a.arrCents)}, ${pct(a.coverage)} planned`,
        tone: tone(a), picked: picked === a.name,
      });
    }
  }
  return (
    <Card className={s.radialCard}>
      <ZoomCanvas width={W} height={H} focus={picked ?? null} label="Product map chart" contentKey={`${by}|${nodes.map((x) => x.key).join(",")}`}>
        <RadialChart nodes={nodes} width={W} height={H} cx={cx} cy={cy} root={root}
          label={`Product areas, sized by ${by === "arr" ? "ARR asking" : f ? "requests" : "open requests"}`} />
      </ZoomCanvas>
    </Card>
  );
}
