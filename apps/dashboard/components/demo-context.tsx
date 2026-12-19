"use client";

import { createContext, useContext } from "react";

// True inside the public read-only demo. AppShell provides it, so client
// code under the shell (the error boundary, forms) can tell a refused demo
// change from a real failure.
export const DemoContext = createContext(false);
export const useIsDemo = () => useContext(DemoContext);

// The demo lets a visitor try moves (drag, swipe, status) on screen only.
// Nothing is saved, and the first such move says so once per page load.
let demoNoted = false;
export const DEMO_NOT_SAVED = "This is the demo, so changes aren't saved.";
export function noteDemoChange(show: (t: { message: string }) => void) {
  if (demoNoted) return;
  demoNoted = true;
  show({ message: DEMO_NOT_SAVED });
}
