"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Btn } from "@crumb/ui";

// Cards that open together with a tool, when they are on the page.
const WITH: Record<string, string[]> = {
  linear: ["two-way-sync"],
  jira: ["two-way-sync"],
  freshdesk: ["freshchat"],
  freshchat: ["freshdesk"],
  // Issues come in through the same connection that sends them out.
  "github-community": ["github"],
};

/**
 * The tiles, or one tool's card. The tool is the address's #hash, so links
 * from anywhere in the app (`/settings/integrations#stripe`) open its card and
 * the browser's Back works. Every card stays mounted: only what shows changes.
 */
export function ToolView({ returned, tiles, children }: { returned: string | null; tiles: ReactNode; children: ReactNode }) {
  const pathname = usePathname();
  const [tool, setTool] = useState(returned);
  const cards = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const known = (id: string) => (/^[a-z-]+$/.test(id) && cards.current?.querySelector(`:scope > #${id}`) ? id
      // GitHub's own card connects it, so it stands in until there are repos to pick.
      : id === "github-community" ? "github" : null);
    const read = () => {
      const id = location.hash.slice(1);
      setTool(id ? known(id) : new URLSearchParams(location.search).get(returned ?? "") ? returned : null);
    };
    if (location.hash) read();
    // A link to a card on this same page moves without a hashchange event.
    const click = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.pathname !== location.pathname || !a.hash || e.metaKey || e.ctrlKey || e.shiftKey) return;
      setTool(known(a.hash.slice(1)));
    };
    addEventListener("hashchange", read);
    addEventListener("popstate", read);
    document.addEventListener("click", click);
    return () => {
      removeEventListener("hashchange", read);
      removeEventListener("popstate", read);
      document.removeEventListener("click", click);
    };
  }, [returned]);

  useEffect(() => {
    if (tool) top.current?.scrollIntoView({ block: "nearest" });
  }, [tool]);

  const close = () => {
    history.pushState(null, "", pathname);
    setTool(null);
  };
  const open = tool ? [tool, ...(WITH[tool] ?? [])].map((id) => `#${id}`).join(", ") : "";

  return (
    <>
      <div hidden={!!tool}>{tiles}</div>
      {tool && (
        <>
          <style>{`.int-cards > :not(${open}) { display: none; }`}</style>
          <div ref={top} className="int-back"><Btn sm variant="ghost" onClick={close}>← All tools</Btn></div>
        </>
      )}
      <div ref={cards} className="int-cards" hidden={!tool}>{children}</div>
    </>
  );
}
