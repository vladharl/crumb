"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { keepInView } from "@crumb/ui";
import { useSheetDrag } from "@/lib/useSheetDrag";
import css from "./views.module.css";

/** Whether the page is at phone width, where a panel is a sheet. */
export function useIsPhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    const sync = () => setPhone(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return phone;
}

/**
 * A button with a panel: under the button on a wide screen, a sheet from the
 * bottom edge on a phone. A click outside, Escape or a drag down closes it.
 */
export function Popover({ button, label, title, action, foot, width, align = "start", open, onOpen, children, className = "dd-trigger sm" }: {
  button: ReactNode;
  /** The button's accessible name. */
  label: string;
  title: string;
  /** Beside the title. */
  action?: ReactNode;
  /** Kept in sight under what scrolls. */
  foot?: ReactNode;
  width: number;
  align?: "start" | "end";
  open: boolean;
  onOpen: (open: boolean) => void;
  children: ReactNode;
  className?: string;
}) {
  const sheet = useIsPhone();
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useRef(() => {});
  close.current = () => onOpen(false);
  useSheetDrag(panel, { enabled: open && sheet, onClose: () => close.current(), scrim });

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !panel.current?.contains(t)) close.current();
    };
    document.addEventListener("pointerdown", away);
    // The panel takes focus, so Tab goes on inside it and Escape closes it.
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
    return () => document.removeEventListener("pointerdown", away);
  }, [open, sheet]);

  useEffect(() => { if (open && !sheet) keepInView(panel.current); }, [open, sheet]);

  // The sheet holds the page still behind it.
  useEffect(() => {
    if (!open || !sheet) return;
    const was = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = was; };
  }, [open, sheet]);

  function onKey(e: ReactKeyboardEvent) {
    if (e.key !== "Escape" || !open) return;
    e.preventDefault();
    e.stopPropagation();
    close.current();
    btn.current?.focus();
  }

  const body = (
    <>
      {sheet && <div ref={scrim} className={css.scrim} aria-hidden onClick={() => close.current()} />}
      <div ref={panel} id={id} role="dialog" aria-label={title} tabIndex={-1} className={`${css.panel} ${sheet ? css.sheet : align === "end" ? css.end : ""}`} style={sheet ? undefined : { width }}>
        {sheet && <div className={css.grab} aria-hidden data-sheet-handle />}
        <div className={css.head} data-sheet-handle>
          <span className={css.title}>{title}</span>
          {action}
        </div>
        <div className={css.body}>{children}</div>
        {foot && <div className={css.foot}>{foot}</div>}
      </div>
    </>
  );

  return (
    <div ref={root} className={css.anchor} onKeyDown={onKey}>
      <button ref={btn} type="button" className={`${className} ${css.trigger} ${open ? css.on : ""}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={label} onClick={() => onOpen(!open)}>
        {button}
      </button>
      {open && (sheet ? createPortal(body, document.body) : body)}
    </div>
  );
}
