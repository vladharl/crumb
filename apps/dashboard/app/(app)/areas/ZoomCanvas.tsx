"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import s from "./areas.module.css";

type View = { x: number; y: number; k: number };

const MAX_K = 2.5;
// Labels never render smaller than this on screen (px), however far out the zoom is.
const MIN_LABEL_PX = 10;

/**
 * A pan-and-zoom surface for a chart of a fixed size (width × height).
 *
 * - Opens fitted to the box, and refits when the box resizes until someone zooms.
 * - Drag to pan, pinch or ctrl/⌘ + wheel (trackpad pinch) to zoom, double-click
 *   or double-tap to zoom in, and the +, − and fit buttons.
 * - `focus` is a node id: the chart glides to the element with that
 *   data-node, and glides back out to the fit when it clears.
 * - A drag never counts as a click on the node under it.
 * - When `contentKey` changes, it glides to fit the new drawing.
 */
export function ZoomCanvas({ width, height, focus, children, label, contentKey }: {
  width: number; height: number; focus?: string | null; children: ReactNode; label: string;
  /** Changes when the drawing changes (a filter drops nodes): the view glides to the new fit. */
  contentKey?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View | null>(null);
  const [glide, setGlide] = useState(false);
  const touched = useRef(false);
  const viewRef = useRef<View | null>(null);
  viewRef.current = view;

  const fit = useCallback((): View | null => {
    const el = boxRef.current;
    if (!el) return null;
    const { clientWidth: w, clientHeight: h } = el;
    // Fit what is drawn, not the whole canvas: a radial chart leaves wide margins.
    let b = { x: 0, y: 0, width, height };
    const svg = el.querySelector("svg");
    try {
      const bb = svg?.getBBox();
      if (bb && bb.width > 0 && bb.height > 0) b = { x: bb.x - 12, y: bb.y - 12, width: bb.width + 24, height: bb.height + 24 };
    } catch { /* not rendered yet */ }
    const k = Math.min(w / b.width, (h - 44) / b.height);
    return { k, x: (w - b.width * k) / 2 - b.x * k, y: (h - 44 - b.height * k) / 2 - b.y * k };
  }, [width, height]);

  const minK = () => (fit()?.k ?? 0.2) * 0.8;
  const clampK = (k: number) => Math.max(minK(), Math.min(MAX_K, k));

  const animateTo = useCallback((v: View | null) => {
    if (!v) return;
    setGlide(true);
    setView(v);
    window.setTimeout(() => setGlide(false), 480);
  }, []);

  /** Zoom by a factor, keeping the point (px, py) in the box still. */
  const zoomAt = useCallback((factor: number, px: number, py: number, smooth = false) => {
    const v = viewRef.current;
    if (!v) return;
    touched.current = true;
    const k = clampK(v.k * factor);
    const next = { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k };
    if (smooth) animateTo(next); else setView(next);
  }, [animateTo]);

  const focusRef = useRef(focus);
  focusRef.current = focus;

  /** The view that centres the node with this id, zoomed in. */
  const focusView = useCallback((id: string): View | null => {
    const el = boxRef.current;
    const node = el?.querySelector<SVGGraphicsElement>(`[data-node="${CSS.escape(id)}"]`);
    const f = fit();
    if (!el || !f || !node || typeof node.getBBox !== "function") return null;
    const b = node.getBBox();
    const k = Math.min(1.6, Math.max(f.k * 1.8, 0.9));
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    return { k, x: el.clientWidth / 2 - cx * k, y: el.clientHeight / 2 - cy * k };
  }, [fit]);

  // First fit. On resize, keep the focused node centred, or refit until
  // someone has zoomed or panned.
  useLayoutEffect(() => {
    setView(fit());
    // Labels grow when zoomed out, which widens the drawing: fit once more.
    const refit = () => { if (!touched.current && !focusRef.current) setView(fit()); };
    const raf = window.setTimeout(refit, 60);
    const raf2 = window.setTimeout(refit, 400);
    document.fonts?.ready.then(refit).catch(() => {});
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return () => { clearTimeout(raf); clearTimeout(raf2); };
    const ro = new ResizeObserver(() => {
      if (focusRef.current) { const v = focusView(focusRef.current); if (v) setView(v); }
      else if (!touched.current) setView(fit());
    });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(raf); clearTimeout(raf2); };
  }, [fit, focusView]);

  // Glide to the focused node, or back out to the fit when focus clears.
  const seen = useRef(false);
  useEffect(() => {
    if (!focus) {
      if (seen.current) animateTo(fit());
      seen.current = true;
      touched.current = false;
      return;
    }
    seen.current = true;
    animateTo(focusView(focus));
  }, [focus, fit, focusView, animateTo]);

  // New content (a filter, a new size measure): once the bubbles have settled,
  // glide to the new fit, or keep the focused node centred.
  const firstContent = useRef(true);
  useEffect(() => {
    if (firstContent.current) { firstContent.current = false; return; }
    const t = window.setTimeout(() => {
      if (focusRef.current) animateTo(focusView(focusRef.current));
      else if (!touched.current) animateTo(fit());
    }, 500);
    return () => clearTimeout(t);
  }, [contentKey, fit, focusView, animateTo]);

  // Wheel: a trackpad pinch (ctrlKey) or ⌘/ctrl + wheel zooms. A plain wheel scrolls the page.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // Pointers: one pans, two pinch. Pointer capture starts only once a drag
  // passes 4px, so a plain tap still reaches the link under it.
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ moved: boolean; start: { x: number; y: number }; v: View; pinch?: { d: number; k: number } } | null>(null);
  const suppressClick = useRef(false);
  const lastTap = useRef(0);

  const local = (e: React.PointerEvent) => {
    const r = boxRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pts.current.set(e.pointerId, local(e));
    const v = viewRef.current;
    if (!v) return;
    if (pts.current.size === 2) {
      const [a, b] = [...pts.current.values()];
      drag.current = { moved: true, start: { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 }, v, pinch: { d: Math.hypot(a!.x - b!.x, a!.y - b!.y), k: v.k } };
      for (const id of pts.current.keys()) boxRef.current?.setPointerCapture?.(id);
    } else {
      drag.current = { moved: false, start: local(e), v };
    }
  };
  const onMove = (e: React.PointerEvent) => {
    if (!pts.current.has(e.pointerId) || !drag.current) return;
    pts.current.set(e.pointerId, local(e));
    const d = drag.current;
    if (d.pinch && pts.current.size >= 2) {
      const [a, b] = [...pts.current.values()];
      const mid = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
      const k = clampK(d.pinch.k * (Math.hypot(a!.x - b!.x, a!.y - b!.y) / d.pinch.d));
      touched.current = true;
      setView({ k, x: mid.x - ((d.start.x - d.v.x) * k) / d.v.k, y: mid.y - ((d.start.y - d.v.y) * k) / d.v.k });
      return;
    }
    const p = local(e);
    const dx = p.x - d.start.x, dy = p.y - d.start.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) { d.moved = true; boxRef.current?.setPointerCapture?.(e.pointerId); }
    touched.current = true;
    setView({ ...d.v, x: d.v.x + dx, y: d.v.y + dy });
  };
  const onUp = (e: React.PointerEvent) => {
    pts.current.delete(e.pointerId);
    const d = drag.current;
    if (d?.moved) {
      suppressClick.current = true;
      window.setTimeout(() => { suppressClick.current = false; }, 0);
    } else if (e.pointerType === "touch") {
      // Double-tap on empty space zooms in.
      const now = Date.now();
      if (now - lastTap.current < 300 && !(e.target as Element).closest("a")) {
        const p = local(e);
        zoomAt(1.8, p.x, p.y, true);
      }
      lastTap.current = now;
    }
    if (pts.current.size === 0) drag.current = null;
    else if (d?.pinch) {
      // One finger stays down after a pinch: carry on as a pan from here.
      const [only] = [...pts.current.values()];
      if (only && viewRef.current) drag.current = { moved: true, start: only, v: viewRef.current };
    }
  };

  const v = view;
  const box = boxRef.current;
  const btn = (f: number) => box && zoomAt(f, box.clientWidth / 2, box.clientHeight / 2, true);
  return (
    <div
      ref={boxRef}
      className={s.zoomBox}
      role="group"
      aria-label={label}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onClickCapture={(e) => { if (suppressClick.current) { e.preventDefault(); e.stopPropagation(); } }}
      onDoubleClick={(e) => {
        if ((e.target as Element).closest("a")) return;
        const r = boxRef.current!.getBoundingClientRect();
        zoomAt(1.8, e.clientX - r.left, e.clientY - r.top, true);
      }}
      data-dragging={drag.current?.moved || undefined}
    >
      <div
        className={s.zoomContent}
        data-glide={glide || undefined}
        style={{
          width, height,
          transform: v ? `translate(${v.x}px, ${v.y}px) scale(${v.k})` : undefined,
          visibility: v ? undefined : "hidden",
          // Text stays readable when zoomed far out (see .zoomContent text rules).
          ["--label-scale" as string]: v ? String(Math.max(1, MIN_LABEL_PX / (12 * v.k))) : "1",
        }}
        data-far={v && v.k < 0.6 ? "" : undefined}
      >
        {children}
      </div>
      <div className={s.zoomBar} onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" className="btn sm ghost" aria-label="Zoom in" onClick={() => btn(1.4)}>+</button>
        <button type="button" className="btn sm ghost" aria-label="Zoom out" onClick={() => btn(1 / 1.4)}>−</button>
        <button type="button" className="btn sm ghost" aria-label="Fit to screen" onClick={() => { touched.current = false; animateTo(fit()); }}>Fit</button>
      </div>
    </div>
  );
}
