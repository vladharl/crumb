"use client";

import { useEffect, useRef, type ReactNode } from "react";
import s from "./areas.module.css";

/** A wide chart on a narrow screen: scrolls sideways and opens on its middle. */
export function CenterScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && el.scrollWidth > el.clientWidth) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, []);
  return <div ref={ref} className={s.wideScroll}>{children}</div>;
}
