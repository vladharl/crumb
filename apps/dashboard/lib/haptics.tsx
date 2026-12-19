"use client";

import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from "react";

/*
 * Haptics on the web, for a few commit taps only (a status pick, Send, Undo).
 *
 * Android: navigator.vibrate works after a user gesture.
 * iPhone: Safari has no vibrate. The one haptic it gives a page is the native
 * switch (<input type="checkbox" switch>, iOS 18+), and only for a real tap:
 * since iOS 26.5 a script's .click() on it is silent. So on iOS a clear
 * <label> for a shared hidden switch lies over the button. The finger taps
 * the label, the label toggles the switch (the haptic), and the label's click
 * clicks the button underneath.
 *
 * This leans on WebKit behavior that Apple already changed once, so every
 * path fails silently: no haptic, and the button still works.
 */

const SWITCH_ID = "crumb-haptic";

let iosCache: boolean | null = null;
/** iOS-class touch Safari with the native switch: the label overlay applies. */
export function iosSwitchHaptics(): boolean {
  if (iosCache !== null) return iosCache;
  if (typeof window === "undefined") return false;
  const touch = matchMedia("(pointer: coarse)").matches;
  const input = document.createElement("input");
  input.setAttribute("switch", "");
  // WebKit reflects the attribute as a `switch` property; other engines don't.
  const hasSwitch = "switch" in input;
  const noVibrate = typeof navigator.vibrate !== "function";
  iosCache = touch && hasSwitch && noVibrate;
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

/** The shared hidden switch that iOS overlays toggle. Mounted once in the app shell. */
export function HapticRoot() {
  const ref = useRef<HTMLInputElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!iosSwitchHaptics()) return;
    setOn(true);
  }, []);
  useEffect(() => {
    ref.current?.setAttribute("switch", "");
  }, [on]);
  if (!on) return null;
  return (
    <input
      ref={ref}
      id={SWITCH_ID}
      type="checkbox"
      tabIndex={-1}
      aria-hidden="true"
      className="haptic-switch"
    />
  );
}

/**
 * Wraps one button so a tap on it ticks. On iOS a clear label lies over the
 * button and forwards the tap to it; on Android the click vibrates; elsewhere
 * nothing changes. Keyboard and screen readers reach the button as before.
 */
export function Haptic({ children, block, className, style }: {
  children: ReactNode;
  /** Fill the row, for a menu item. */
  block?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const [ios, setIos] = useState(false);
  useEffect(() => setIos(iosSwitchHaptics()), []);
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
        <label
          htmlFor={SWITCH_ID}
          className="haptic-hit"
          aria-hidden="true"
          onClick={(e) => {
            const btn = e.currentTarget.parentElement?.querySelector<HTMLElement>("button, a");
            // A disabled button gets no tick and no click: cancel the toggle too.
            if (!btn || (btn as HTMLButtonElement).disabled || btn.getAttribute("aria-disabled") === "true") {
              e.preventDefault();
              return;
            }
            btn.click();
          }}
        />
      )}
    </span>
  );
}
