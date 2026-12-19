"use client";

import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from "react";

/*
 * Haptics on the web, for a few commit taps only (a status pick, Send, Undo).
 *
 * Android: navigator.vibrate works after a user gesture.
 * iPhone: no browser on iOS has vibrate. The one haptic a page gets is the
 * native switch (<input type="checkbox" switch>, iOS 18+). Since iOS 26.5 it
 * fires only when the finger lands on the switch itself: a script's .click()
 * and a <label> tap are both silent. So on iOS a see-through native switch
 * lies over the button. The finger taps the switch (the haptic), and the
 * switch's click clicks the button underneath.
 *
 * This leans on WebKit behavior that Apple has changed before, so every path
 * fails silently: no haptic, and the button still works.
 */

let iosCache: boolean | null = null;
/** iPhone, iPad or iPod, in any browser (all of them use WebKit on iOS). */
export function iosSwitchHaptics(): boolean {
  if (iosCache !== null) return iosCache;
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent;
  // iPadOS asks for the desktop site and says "Macintosh", but has touch.
  const ios = /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  iosCache = ios && typeof navigator.vibrate !== "function";
  return iosCache;
}

/** A short tick where navigator.vibrate exists (Android). No-op elsewhere. */
export function tick(ms = 8) {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function" && matchMedia("(pointer: coarse)").matches) {
      navigator.vibrate(ms);
    }
  } catch {
    /* blocked or unsupported: no haptic */
  }
}

function target(el: HTMLElement): HTMLElement | null {
  const btn = el.parentElement?.querySelector<HTMLElement>("button, a");
  if (!btn || (btn as HTMLButtonElement).disabled || btn.getAttribute("aria-disabled") === "true") return null;
  return btn;
}

/**
 * Wraps one button so a tap on it ticks. On iOS a see-through native switch
 * lies over the button and forwards the tap to it; on Android the click
 * vibrates; elsewhere nothing changes. Keyboard and screen readers reach the
 * button as before.
 */
export function Haptic({ children, block, className, style }: {
  children: ReactNode;
  /** Fill the row, for a menu item. */
  block?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const [ios, setIos] = useState(false);
  const hit = useRef<HTMLInputElement>(null);
  useEffect(() => setIos(iosSwitchHaptics()), []);
  useEffect(() => {
    hit.current?.setAttribute("switch", "");
  }, [ios]);
  return (
    <span
      className={["haptic", block ? "haptic-block" : "", className].filter(Boolean).join(" ")}
      style={style}
      onClickCapture={ios ? undefined : (e) => {
        const btn = (e.target as HTMLElement).closest("button, a");
        if (btn && !(btn as HTMLButtonElement).disabled && btn.getAttribute("aria-disabled") !== "true") tick();
      }}
    >
      {children}
      {ios && (
        <input
          ref={hit}
          type="checkbox"
          className="haptic-hit"
          tabIndex={-1}
          aria-hidden="true"
          onClick={(e) => {
            const btn = target(e.currentTarget);
            // A disabled button gets no tick and no click: cancel the toggle too.
            if (!btn) {
              e.preventDefault();
              return;
            }
            btn.click();
          }}
          onChange={() => {}}
        />
      )}
    </span>
  );
}
