"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { Card, CardHead, Dropdown, Switch } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import { CopySnippetButton } from "../install/CopySnippetButton";
import { setPublicPagesEnabled } from "./actions";

// The opt-in for the public roadmap and changelog (app/[slug]), and once it's
// on, the two links to share (none while the workspace's address is taken).
export function PublicPagesCard({ enabled, isAdmin, addressTaken, roadmapUrl, changelogUrl }: {
  enabled: boolean;
  isAdmin: boolean;
  addressTaken: boolean;
  roadmapUrl: string;
  changelogUrl: string;
}) {
  const [on, setOn] = useState(enabled);
  const [embed, setEmbed] = useState<"roadmap" | "changelog">("roadmap");
  const embedUrl = embed === "roadmap" ? roadmapUrl : changelogUrl;
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // Non-admins get a real disabled switch (dimmed, announced as unavailable).
  // While a save is in flight it only dims and ignores clicks, keeping focus.
  const toggle = () => {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const res = await setPublicPagesEnabled(!on);
      if (res.ok) setOn(!on);
      else setError(errorMessage(res.error));
    });
  };

  return (
    <Card>
      <CardHead title="Public pages" />
      <div className="card-body col gap-4">
        <p className="text-sm note">
          Anyone with the link can see them. They show only public roadmap items and entries, never customer data.
        </p>
        <label className="row gap-3 center" style={{ opacity: pending ? 0.55 : 1, cursor: isAdmin ? "pointer" : "default" }}>
          <Switch on={on} onClick={toggle} disabled={!isAdmin} />
          <span className="text-sm fw-med">Publish the roadmap and changelog</span>
        </label>
        {!isAdmin && <p className="text-xs muted note">Only workspace admins can change this.</p>}
        {addressTaken ? (
          <p className="text-sm note">
            This workspace address is reserved. Change it to publish these pages.
          </p>
        ) : on && (
          <div className="col gap-2">
            {([["Roadmap", roadmapUrl], ["Changelog", changelogUrl]] as const).map(([label, url]) => (
              <div key={label} className="row gap-3 center">
                <span className="eyebrow" style={{ width: 72, flexShrink: 0 }}>{label}</span>
                <a href={url} target="_blank" rel="noreferrer" className="mono text-xs truncate grow" style={{ color: "var(--text)" }}>{url}</a>
                <CopySnippetButton snippet={url} label={`Copy the ${label.toLowerCase()} link`} />
              </div>
            ))}
            <div className="row gap-3 center">
              <span className="eyebrow" style={{ width: 72, flexShrink: 0 }}>Feed</span>
              <a href={`${changelogUrl}/rss.xml`} target="_blank" rel="noreferrer" className="mono text-xs truncate grow" style={{ color: "var(--text)" }}>{changelogUrl}/rss.xml</a>
              <CopySnippetButton snippet={`${changelogUrl}/rss.xml`} label="Copy the changelog feed link" />
            </div>
            <div className="row gap-3 center">
              <span className="eyebrow" style={{ width: 72, flexShrink: 0 }}>Embed</span>
              <Dropdown ariaLabel="Page to embed" value={embed} size="sm"
                options={[{ value: "roadmap", label: "Roadmap" }, { value: "changelog", label: "Changelog" }]}
                onChange={v => setEmbed(v as typeof embed)} />
              <code className="mono text-xs truncate grow">{embedSnippet(embedUrl, embed)}</code>
              <CopySnippetButton snippet={embedSnippet(embedUrl, embed)} label={`Copy the ${embed} embed code`} />
            </div>
          </div>
        )}
        {error && (
          <div role="alert" className="text-sm" style={{
            background: "var(--err-bg)",
            border: "1px solid var(--err-border)",
            color: "var(--err-text)",
            borderRadius: "var(--r-sm)",
            padding: "8px 10px",
          }}>{error}</div>
        )}
      </div>
    </Card>
  );
}

// An iframe of the read-only roadmap or changelog (app/[slug]/*/embed).
const embedSnippet = (pageUrl: string, page: "roadmap" | "changelog") =>
  `<iframe src="${pageUrl}/embed" title="${page === "roadmap" ? "Roadmap" : "Changelog"}" style="width:100%;height:560px;border:0" loading="lazy"></iframe>`;
