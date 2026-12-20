"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

/**
 * The selection pill of a nav list (the sidebar, the phone tab bar). One pill
 * slides to the chosen item with a small overshoot, instead of the highlight
 * jumping. It moves on the click, so it doesn't wait for the next page to load,
 * then settles on whatever the page marks aria-current.
 *
 * Put it as the first child of the list; the list must be position: relative.
 * `inner` aims the pill at a part of the item (the tab bar's icon pill).
 * `watch` re-places it when the route or an open menu changes.
 */
export function NavGlide({ inner, watch }: { inner?: string; watch: unknown }) {
  const ref = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);

  const place = useCallback((target?: HTMLElement | null) => {
    const pill = ref.current;
    const host = pill?.parentElement;
    if (!pill || !host) return;
    let el = target
      ?? host.querySelector<HTMLElement>('[aria-expanded="true"]')
      ?? host.querySelector<HTMLElement>('[aria-current="page"]');
    // A hidden sub-page (the folded sidebar) lights its parent instead.
    if (el && (el.getClientRects().length === 0 || el.closest("[data-folded]"))) {
      el = el.closest<HTMLElement>("[data-glide-parent]")?.querySelector<HTMLElement>(":scope > a") ?? el;
    }
    if (el && inner) el = el.querySelector<HTMLElement>(inner) ?? el;
    if (!el || el.getClientRects().length === 0) {
      delete host.dataset.glide;
      pill.dataset.on = "";
      placed.current = false;
      return;
    }
    const h = host.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (!placed.current) pill.style.transition = "none";
    pill.style.width = `${r.width}px`;
    pill.style.height = `${r.height}px`;
    pill.style.transform = `translate(${r.left - h.left}px, ${r.top - h.top}px)`;
    pill.dataset.tone = el.closest(".needs") ? "needs" : "";
    pill.dataset.on = "1";
    host.dataset.glide = "";
    if (!placed.current) {
      // The first placement jumps into place; later ones slide.
      void pill.offsetWidth;
      pill.style.transition = "";
      placed.current = true;
    }
  }, [inner]);

  useLayoutEffect(() => { place(); }, [watch, place]);

  useEffect(() => {
    const host = ref.current?.parentElement;
    if (!host) return;
    // Slide on the click, before the next page has loaded.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!link || !host.contains(link) || link.target === "_blank") return;
      place(link);
    };
    const resize = new ResizeObserver(() => place());
    resize.observe(host);
    host.addEventListener("click", onClick);
    return () => { host.removeEventListener("click", onClick); resize.disconnect(); };
  }, [place]);

  return <span ref={ref} className="nav-glide" aria-hidden="true" />;
}
