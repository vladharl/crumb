"use client";

import { useCallback, useEffect, useState } from "react";

// Light, dark or follow the device. The choice is per browser (localStorage),
// like "Later" in Needs you: no account setting, no migration. Only the
// signed-in app reads it; public pages (portal, changelog, sign-in) stay light
// because a workspace brands them for its own customers.

export type ThemePref = "system" | "light" | "dark";
export const THEME_KEY = "crumb-theme";
const LIGHT_BAR = "#FAFAF7";
const DARK_BAR = "#141418";

// Runs before first paint (inline in the app layout), so a dark page never
// flashes light. Kept tiny and dependency-free on purpose.
export const THEME_BOOT = `(function(){try{var p=localStorage.getItem("${THEME_KEY}");var d=p==="dark"||(p!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.setAttribute("data-theme",d?"dark":"light");}catch(e){}})();`;

function readPref(): ThemePref {
  try {
    const p = localStorage.getItem(THEME_KEY);
    return p === "light" || p === "dark" ? p : "system";
  } catch {
    return "system";
  }
}

function resolve(pref: ThemePref): "light" | "dark" {
  if (pref !== "system") return pref;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function apply(mode: "light" | "dark", fade: boolean) {
  const root = document.documentElement;
  if (root.getAttribute("data-theme") === mode) return;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (fade && !still) {
    root.classList.add("theme-fade");
    window.setTimeout(() => root.classList.remove("theme-fade"), 260);
  }
  root.setAttribute("data-theme", mode);
  let bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!bar) {
    bar = document.createElement("meta");
    bar.name = "theme-color";
    document.head.appendChild(bar);
  }
  bar.content = mode === "dark" ? DARK_BAR : LIGHT_BAR;
}

/** Keeps <html data-theme> in step with the choice and, on "system", with the
 *  device. Mounted once by the app shell; leaving the app puts light back. */
export function useTheme() {
  const [pref, setPrefState] = useState<ThemePref>("system");

  useEffect(() => {
    const first = readPref();
    setPrefState(first);
    apply(resolve(first), false);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onDevice = () => { if (readPref() === "system") apply(resolve("system"), true); };
    // Another tab changed it: follow.
    const onStorage = (e: StorageEvent) => {
      if (e.key !== THEME_KEY) return;
      const next = readPref();
      setPrefState(next);
      apply(resolve(next), true);
    };
    mq.addEventListener("change", onDevice);
    window.addEventListener("storage", onStorage);
    return () => {
      mq.removeEventListener("change", onDevice);
      window.removeEventListener("storage", onStorage);
      document.documentElement.removeAttribute("data-theme");
      const bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      if (bar) bar.content = LIGHT_BAR;
    };
  }, []);

  const setPref = useCallback((next: ThemePref) => {
    try {
      if (next === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch { /* private mode: still switch for this page */ }
    setPrefState(next);
    apply(resolve(next), true);
  }, []);

  return { pref, setPref };
}

export const THEME_LABELS: Record<ThemePref, string> = {
  system: "Match device",
  light: "Light",
  dark: "Dark",
};
