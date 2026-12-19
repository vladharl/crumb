"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import s from "./areas.module.css";

/** One bubble on the radial chart, already laid out by the server. */
export type RadialNode = {
  key: string;
  kind: "theme" | "area";
  /** The theme an area hangs from. */
  parent?: string;
  x: number; y: number; r: number;
  /** Where the label sits. */
  lx: number; ly: number;
  anchor: "start" | "middle" | "end";
  label: string;
  tick?: string;
  href: string;
  aria: string;
  tone: string;
  picked: boolean;
};

type Geo = { x: number; y: number; r: number; lx: number; ly: number; o: number };
type Shown = { node: RadialNode; geo: Geo };

const DURATION = 480;
const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const geoOf = (n: RadialNode, o = 1): Geo => ({ x: n.x, y: n.y, r: n.r, lx: n.lx, ly: n.ly, o });

/**
 * The radial map's bubbles, links and labels. When the data changes (size by
 * ARR or requests, a filter, a date range), every bubble glides from where it
 * is to its new size and place: new ones grow in, gone ones shrink away.
 */
export function RadialChart({ nodes, width, height, cx, cy, root, label }: {
  nodes: RadialNode[]; width: number; height: number; cx: number; cy: number; root: string; label: string;
}) {
  // What is on screen now, by key. Read and written by the tween.
  const now = useRef<Map<string, Shown>>(new Map());
  const [, paint] = useState(0);
  const raf = useRef(0);

  useLayoutEffect(() => {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const before = now.current;
    const targets = new Map<string, Shown>();
    // Where each bubble starts: where it is now, or (new) at its place with no size.
    const start = new Map<string, Geo>();
    for (const n of nodes) {
      targets.set(n.key, { node: n, geo: geoOf(n) });
      start.set(n.key, before.get(n.key)?.geo ?? { ...geoOf(n, 0), r: 0 });
    }
    // Gone bubbles shrink and fade where they are.
    for (const [k, v] of before) {
      if (targets.has(k)) continue;
      targets.set(k, { node: v.node, geo: { ...v.geo, r: 0, o: 0 } });
      start.set(k, v.geo);
    }
    const moves = [...targets].some(([k, v]) => {
      const a = start.get(k)!, b = v.geo;
      return a.x !== b.x || a.y !== b.y || a.r !== b.r || a.lx !== b.lx || a.ly !== b.ly || a.o !== b.o;
    });
    cancelAnimationFrame(raf.current);
    const settle = () => {
      now.current = new Map(nodes.map((n) => [n.key, { node: n, geo: geoOf(n) }]));
      paint((x) => x + 1);
    };
    if (reduce || !moves) { settle(); return; }

    const t0 = performance.now();
    const step = (t: number) => {
      const p = ease(Math.min(1, (t - t0) / DURATION));
      const frame = new Map<string, Shown>();
      for (const [k, v] of targets) {
        const a = start.get(k)!, b = v.geo;
        frame.set(k, { node: v.node, geo: {
          x: mix(a.x, b.x, p), y: mix(a.y, b.y, p), r: Math.max(0, mix(a.r, b.r, p)),
          lx: mix(a.lx, b.lx, p), ly: mix(a.ly, b.ly, p), o: mix(a.o, b.o, p),
        } });
      }
      now.current = frame;
      paint((x) => x + 1);
      if (p < 1) raf.current = requestAnimationFrame(step);
      else settle();
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [nodes]);

  // Before the first effect runs, draw the target so the server HTML matches.
  const shown = now.current.size ? [...now.current.values()] : nodes.map((n) => ({ node: n, geo: geoOf(n) }));
  const themes = shown.filter((v) => v.node.kind === "theme");
  const areas = shown.filter((v) => v.node.kind === "area");
  const at = new Map(shown.map((v) => [v.node.key, v.geo]));
  const curve = (p: { x: number; y: number }, q: { x: number; y: number }) => {
    const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    const c = { x: cx + (m.x - cx) * 1.15, y: cy + (m.y - cy) * 1.15 };
    return `M${p.x.toFixed(1)},${p.y.toFixed(1)} Q${c.x.toFixed(1)},${c.y.toFixed(1)} ${q.x.toFixed(1)},${q.y.toFixed(1)}`;
  };

  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className={s.gaps} role="img" aria-label={label}>
      {themes.map(({ node, geo }) => (
        <path key={node.key} d={curve({ x: cx, y: cy }, geo)} className={s.radLink} opacity={geo.o} />
      ))}
      {areas.map(({ node, geo }) => {
        const p = at.get(node.parent ?? "");
        return p ? <path key={node.key} d={curve(p, geo)} className={s.radLink} opacity={Math.min(geo.o, p.o)} /> : null;
      })}
      <circle cx={cx} cy={cy} r={34} fill="var(--text)" />
      <text x={cx} y={cy + 5} textAnchor="middle" className={s.radRoot}>{root}</text>
      {shown.map(({ node: n, geo: g }) => (
        <g key={n.key} opacity={g.o}>
          <Link href={n.href} scroll={false} aria-label={n.aria}>
            <circle cx={g.x} cy={g.y} r={g.r} className={`${s.bubble} ${s.radBubble} ${s[n.tone]}`} data-picked={n.picked || undefined} data-node={n.key} />
          </Link>
          {n.kind === "theme" ? (
            <text x={g.x} y={g.y - g.r - 6} textAnchor="middle" className={s.radTheme}>{n.label}</text>
          ) : (
            <>
              <text x={g.lx} y={g.ly - 2} textAnchor={n.anchor} className={s.bubbleLabel}>{n.label}</text>
              {/* Keyed by its text, so a new figure fades in rather than snapping. */}
              <text key={n.tick} x={g.lx} y={g.ly + 12} textAnchor={n.anchor} className={`${s.gapTick} ${s.swap}`}>{n.tick}</text>
            </>
          )}
        </g>
      ))}
    </svg>
  );
}
