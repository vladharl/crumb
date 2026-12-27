"use client";

import type { MouseEvent, ReactNode } from "react";

/**
 * A <tbody> whose rows open their page from any cell. Mark each row's link with
 * data-row-link: a click elsewhere in that row follows it, and a middle, Ctrl or
 * ⌘ click opens a new tab. Other links and buttons keep their own click, and
 * the link stays the row's one tab stop. (globals.css has the cursor and hover.
 * A <tr> can't be relied on to hold an overlay like .row-open's in every
 * browser, hence the handler.)
 */
export function LinkedRows({ children }: { children: ReactNode }) {
  const follow = (e: MouseEvent<HTMLElement>) => {
    const at = e.target as HTMLElement;
    if (e.defaultPrevented || e.button > 1 || at.closest("a, button, input, label")) return;
    if (window.getSelection()?.toString()) return; // they were selecting text
    const link = at.closest("tr")?.querySelector<HTMLAnchorElement>("[data-row-link]");
    if (!link) return;
    if (e.button === 1 || e.metaKey || e.ctrlKey) window.open(link.href, "_blank", "noopener");
    else link.click();
  };
  return <tbody data-linked-rows onClick={follow} onAuxClick={follow}>{children}</tbody>;
}
