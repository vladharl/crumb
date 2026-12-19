"use client";

import { useEffect, useRef, type ReactNode } from "react";
import s from "./areas.module.css";

/**
 * The picked area's panel. On a narrow screen it sits above the map, so a
 * tap further down glides the page up to it. On a wide screen it is sticky
 * beside the map and the page stays where it is.
 */
export function DetailReveal({ id, children }: { id: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !window.matchMedia("(max-width: 1100px)").matches) return;
    const top = el.getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight * 0.6) {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: window.scrollY + top - 72, behavior: reduce ? "auto" : "smooth" });
    }
  }, [id]);
  return <div ref={ref} className={s.detailWrap} key={id}>{children}</div>;
}
