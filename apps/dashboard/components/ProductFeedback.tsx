"use client";

import { useEffect } from "react";

type CrumbApi = {
  open: () => void;
  identify: (o: { jwt: string }) => void;
  shutdown: () => void;
  onTokenExpired: (cb: () => void) => void;
};
const crumb = () => (window as unknown as { crumb?: CrumbApi }).crumb;

async function fetchToken(): Promise<{ workspace: string; token: string } | null> {
  try {
    const res = await fetch("/api/feedback-token", { cache: "no-store" });
    return res.status === 200 ? await res.json() : null;
  } catch { return null; }
}

// Crumb's own feedback widget, in the app (lib/product-feedback). These pages
// show a workspace's customers and their requests, which must not travel to
// another workspace unseen: no page logs, no recording, and only the page's
// path (not its title or search). What a person types or attaches is theirs.
export function ProductFeedback() {
  useEffect(() => {
    let gone = false;
    void fetchToken().then(t => {
      if (!t || gone) return;
      const live = crumb();
      if (live) { live.identify({ jwt: t.token }); return; }
      const s = document.createElement("script");
      s.src = "/widget.js";
      s.dataset.workspace = t.workspace;
      s.dataset.userJwt = t.token;
      s.dataset.record = "off";
      s.dataset.captureLogs = "false";
      s.dataset.pageDetails = "false";
      // Phones and tablets: the tab bar owns that corner, so the More sheet
      // has "Send feedback" in the pill's place.
      if (window.matchMedia("(max-width: 1024px)").matches) s.dataset.launcher = "hidden";
      s.onload = () => {
        if (gone) crumb()?.shutdown();
        crumb()?.onTokenExpired(() => void fetchToken().then(n => { if (n) crumb()?.identify({ jwt: n.token }); }));
      };
      document.body.appendChild(s);
    });
    return () => { gone = true; crumb()?.shutdown(); };
  }, []);
  return null;
}

export function openProductFeedback(): void {
  crumb()?.open();
}
