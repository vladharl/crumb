"use client";

import Link from "next/link";
import { useState } from "react";
import { attempt, useTransition } from "@/lib/use-save";
import { Card, CardHead, Dropdown, Switch } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
import { errorMessage } from "@/lib/action-error";
import type { Portal } from "@/lib/portal/config";
import { CopySnippetButton } from "../install/CopySnippetButton";
import { savePortal } from "./actions";
import { moderate } from "../../thread/[shortId]/portal-actions";
import { LocalDate } from "@/components/LocalDate";
import { cut } from "@/lib/cut";

type QueueRow = { id: string; shortId: string; title: string; body: string; author: string; flags: string[]; createdAt: string };

const APPROVAL = [
  { value: "all", label: "Hold every post for approval" },
  { value: "flagged", label: "Show at once, hold flagged posts" },
];

export function PortalSettings({ initial, pagesOn, isAdmin, canModerate, url, themes, accounts, queue }: {
  initial: Portal;
  pagesOn: boolean;
  isAdmin: boolean;
  canModerate: boolean;
  url: string;
  themes: Array<{ id: string; name: string }>;
  accounts: Array<{ id: string; name: string }>;
  queue: QueueRow[];
}) {
  const [cfg, setCfg] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [done, setDone] = useState<Set<string>>(new Set());

  const save = (next: Portal) => {
    const before = cfg;
    setCfg(next);
    setError(null);
    start(async () => {
      const r = await attempt(savePortal(next));
      if (!r.ok) { setCfg(before); setError(errorMessage(r.error)); }
    });
  };

  const act = (id: string, action: "approve" | "reject" | "ban") => start(async () => {
    const r = await moderate(id, action);
    if (r.ok) setDone(d => new Set(d).add(id));
    else setError(errorMessage(r.error));
  });

  const waiting = queue.filter(q => !done.has(q.id));

  return (
    <>
      <Card>
        <CardHead title="Ideas portal" />
        <div className="card-body col gap-4">
          <p className="text-sm note">A public page where anyone can post ideas, vote and comment. Posts land in your inbox.</p>
          <label className="row gap-3 center" style={{ opacity: pending ? 0.55 : 1, cursor: isAdmin ? "pointer" : "default" }}>
            <Switch on={cfg.enabled} onClick={() => !pending && save({ ...cfg, enabled: !cfg.enabled })} disabled={!isAdmin || !pagesOn} />
            <span className="text-sm fw-med">Publish the ideas portal</span>
          </label>
          {!pagesOn && <p className="text-sm note">Turn on <Link href="/settings/branding">public pages</Link> first.</p>}
          {!isAdmin && <p className="text-xs muted note">Only workspace admins can change this.</p>}
          {cfg.enabled && pagesOn && (
            <div className="row gap-3 center">
              <span className="eyebrow" style={{ width: 72, flexShrink: 0 }}>Link</span>
              <a href={url} target="_blank" rel="noreferrer" className="mono text-xs truncate grow" style={{ color: "var(--text)" }}>{url}</a>
              <CopySnippetButton snippet={url} label="Copy the portal link" />
            </div>
          )}
          <div className="col gap-2">
            <div className="field-label">New posts</div>
            <Dropdown
              ariaLabel="New posts"
              value={cfg.approval}
              disabled={!isAdmin || pending}
              onChange={v => save({ ...cfg, approval: v === "flagged" ? "flagged" : "all" })}
              options={APPROVAL}
            />
          </div>
          <div className="col gap-2">
            <div className="field-label">Boards</div>
            {themes.length ? (
              <MultiPick
                ariaLabel="Boards"
                none="One board for everything"
                disabled={!isAdmin || pending}
                value={cfg.boards}
                onChange={boards => save({ ...cfg, boards })}
                options={themes.map(t => ({ value: t.id, label: t.name }))}
              />
            ) : (
              <p className="text-sm note" style={{ margin: 0 }}>Boards come from your <Link href="/areas">areas</Link>.</p>
            )}
          </div>
          <div className="col gap-2">
            <div className="field-label">Private boards</div>
            <MultiPick
              ariaLabel="Customers with a private board"
              none="None"
              disabled={!isAdmin || pending || accounts.length === 0}
              value={cfg.privateAccounts}
              onChange={privateAccounts => save({ ...cfg, privateAccounts })}
              options={accounts.map(a => ({ value: a.id, label: a.name }))}
            />
            <span className="text-2xs muted">Each of these customers gets a board only their team can see.</span>
          </div>
          {error && <div role="alert" className="text-sm" style={{ color: "var(--err-text)" }}>{error}</div>}
        </div>
      </Card>

      <Card>
        <CardHead title={`Waiting for approval${waiting.length ? ` (${waiting.length})` : ""}`} />
        <div className="card-body col gap-3">
          {waiting.length === 0 ? (
            <p className="text-sm note">Nothing waiting.</p>
          ) : waiting.map(q => (
            <div key={q.id} data-gone={`/thread/${q.shortId}`} className="col gap-2" style={{ borderTop: "var(--border)", paddingTop: 12, overflowWrap: "anywhere" }}>
              <div className="row gap-2" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
                <Link href={`/thread/${q.shortId}`} className="fw-med" style={{ color: "var(--text)" }}>{q.title}</Link>
                <span className="text-xs muted">{q.author} · <LocalDate at={q.createdAt} /></span>
              </div>
              {q.body && <p className="text-sm note" style={{ margin: 0 }}>{q.body.length > 240 ? `${cut(q.body, 239)}…` : q.body}</p>}
              {q.flags.length > 0 && <p className="text-xs" style={{ margin: 0, color: "var(--err-text)" }}>Flagged: {q.flags.join(", ")}</p>}
              {canModerate && (
                <div className="row gap-2" style={{ flexWrap: "wrap" }}>
                  <button className="btn sm primary" disabled={pending} onClick={() => act(q.id, "approve")}>Approve</button>
                  <button className="btn sm" disabled={pending} onClick={() => act(q.id, "reject")}>Reject</button>
                  <button className="btn sm ghost" disabled={pending} onClick={() => act(q.id, "ban")}>Reject and ban author</button>
                </div>
              )}
            </div>
          ))}
        </div>
      </Card>
    </>
  );
}
