"use client";

import { useEffect } from "react";

// The groups whose selection glides, and how each names its chosen item.
const GROUPS = ".seg, .topnav";
const SELECTED =
  ':scope > [aria-selected="true"], :scope > [aria-pressed="true"], :scope > [aria-checked="true"], :scope > [aria-current="page"]';

/**
 * Tab pill glide. Each `.seg` and the top nav draw their selection as one
 * pill (a ::before in globals.css) that slides to the chosen item: the edge
 * in the direction of travel moves first and the back edge catches up.
 *
 * This writes only CSS variables and data attributes on the group, so no
 * component has to opt in and React's children stay untouched. A group is
 * marked data-glide only once it has a pill; until then (no JS, or nothing
 * selected) the per-item fill in globals.css still marks the selection.
 */
export function SegGlide() {
  useEffect(() => {
    let frame = 0;
    const sized = new WeakSet<Element>();
    const resize = new ResizeObserver(() => schedule());

    function place(group: HTMLElement) {
      const item = group.querySelector<HTMLElement>(SELECTED);
      if (!item || item.offsetWidth === 0) {
        delete group.dataset.glide;
        delete group.dataset.glideDir;
        return;
      }
      const left = item.offsetLeft;
      const right = group.clientWidth - (left + item.offsetWidth);
      const prev = Number(group.style.getPropertyValue("--glide-l") || NaN);
      const prevR = Number(group.style.getPropertyValue("--glide-r") || NaN);
      if (prev === left && prevR === right && group.dataset.glide !== undefined) return;
      if (group.dataset.glide !== undefined && !Number.isNaN(prev) && prev !== left) {
        group.dataset.glideDir = left > prev ? "right" : "left";
      }
      group.style.setProperty("--glide-l", String(left));
      group.style.setProperty("--glide-r", String(right));
      // The first placement jumps into place; later ones glide.
      if (group.dataset.glide === undefined) requestAnimationFrame(() => { group.dataset.glide = ""; });
      if (!sized.has(group)) { sized.add(group); resize.observe(group); }
    }

    function run() {
      frame = 0;
      document.querySelectorAll<HTMLElement>(GROUPS).forEach(place);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(run);
    }

    // A selection changes an attribute; a new page brings new groups.
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-selected", "aria-pressed", "aria-checked", "aria-current"],
    });
    window.addEventListener("resize", schedule);
    document.fonts?.ready.then(schedule);
    schedule();

    return () => {
      mo.disconnect();
      resize.disconnect();
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return null;
}
