"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import type { Audience } from "@/lib/changelog";
import { runAction } from "@/components/ReplyComposer";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import { createChangelogEntry, updateChangelogEntry, publishEntry, deleteChangelogEntry, draftChangelogBody, draftFromShipped } from "./actions";
import { cleanLinks } from "@/lib/changelog-release";
import type { ChangelogLink } from "@crumb/db";
import { AnnounceControls, publishedMessage } from "./Announce";
import { LocalDate } from "@/components/LocalDate";

export type ChangelogRow = {
  id: string;
  title: string;
  body: string;
  isPublic: boolean;
  publishedAt: string | null;
  version: string | null;
  links: ChangelogLink[];
  // A draft's audience: who publishing it would email (an initiative's
  // askers and followers, and the public followers). Null when publishing
  // emails no one, and once published.
  audience: Audience | null;
};

export function ChangelogList({ entries, canManage, aiDraft = false, only = false }: { entries: ChangelogRow[]; canManage: boolean; aiDraft?: boolean; only?: boolean }) {
  const drafts = entries.filter((e) => !e.publishedAt);
  const published = entries.filter((e) => e.publishedAt);

  if (only) {
    return entries.length > 0
      ? <>{entries.map((e) => <EntryCard key={e.id} entry={e} canManage={canManage} aiDraft={aiDraft} />)}</>
      : <div className="card"><div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>This entry is gone.</p></div></div>;
  }

  return (
    <div className="col gap-4">
      {canManage && (
        <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
          <NewEntry />
          <FromShipped ai={aiDraft} />
        </div>
      )}

      {drafts.length > 0 && (
        <section className="col gap-2">
          <h2 className="eyebrow">Drafts</h2>
          {drafts.map((e) => (
            <EntryCard key={e.id} entry={e} canManage={canManage} aiDraft={aiDraft} />
          ))}
        </section>
      )}

      <section className="col gap-2">
        <h2 className="eyebrow">Published</h2>
        {published.length === 0 ? (
          <div className="card">
            <div className="card-body">
              <p className="text-sm muted" style={{ margin: 0 }}>
                Nothing published yet.
              </p>
            </div>
          </div>
        ) : (
          published.map((e) => <EntryCard key={e.id} entry={e} canManage={canManage} aiDraft={aiDraft} />)
        )}
      </section>
    </div>
  );
}

// Links are typed one per line; each gets a label from its address
// ("Pull request #42", "docs.acme.com").
const linksText = (links: ChangelogLink[]) => links.map((l) => l.url).join("\n");
const parseLinks = (text: string) => cleanLinks(text.split(/\s+/).filter(Boolean).map((url) => ({ url, label: "" })));

function ReleaseFields({ version, setVersion, links, setLinks, disabled }: {
  version: string; setVersion: (v: string) => void; links: string; setLinks: (v: string) => void; disabled: boolean;
}) {
  return (
    <div className="row gap-3" style={{ flexWrap: "wrap" }}>
      <label className="col gap-1" style={{ flex: "0 1 140px", minWidth: 0 }}>
        <span className="eyebrow">Version</span>
        <input className="input mono" value={version} onChange={(e) => setVersion(e.target.value)} disabled={disabled} placeholder="2.4.0" maxLength={40} />
      </label>
      <label className="col gap-1" style={{ flex: "1 1 260px", minWidth: 0 }}>
        <span className="eyebrow">Links, one per line</span>
        <textarea className="input" rows={2} value={links} onChange={(e) => setLinks(e.target.value)} disabled={disabled} placeholder="Pull request, docs page" />
      </label>
    </div>
  );
}

function EntryLinks({ version, links }: { version: string | null; links: ChangelogLink[] }) {
  if (!version && links.length === 0) return null;
  return (
    <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
      {version && <span className="pill mono text-xs">{version}</span>}
      {links.map((l) => (
        <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="text-xs" style={{ color: "var(--text)", textDecoration: "underline" }}>{l.label}</a>
      ))}
    </div>
  );
}

function FromShipped({ ai }: { ai: boolean }) {
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="btn sm ghost"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await runAction(toast, () => draftFromShipped());
          if (r) toast.show({ message: `Draft made from ${r.count} shipped ${r.count === 1 ? "request" : "requests"}.` });
        })
      }
    >
      {pending ? "Drafting…" : ai ? "Draft from what shipped, with AI" : "Draft from what shipped"}
    </button>
  );
}

function NewEntry() {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [version, setVersion] = useState("");
  const [links, setLinks] = useState("");
  const [pending, start] = useTransition();

  if (!open) {
    return (
      <button type="button" className="btn sm" onClick={() => setOpen(true)}>
        + New entry
      </button>
    );
  }
  return (
    <div className="card" style={{ flex: "1 1 100%" }}>
      <div className="card-body col gap-3">
        <label className="col gap-1">
          <span className="eyebrow">Title</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} disabled={pending} placeholder="What shipped" />
        </label>
        <label className="col gap-1">
          <span className="eyebrow">Body</span>
          <textarea className="input" rows={4} value={body} onChange={(e) => setBody(e.target.value)} disabled={pending}  />
        </label>
        <ReleaseFields version={version} setVersion={setVersion} links={links} setLinks={setLinks} disabled={pending} />
        <div className="row gap-2">
          <button
            type="button"
            className="btn sm"
            disabled={pending || !title.trim()}
            onClick={() =>
              start(async () => {
                if (!(await runAction(toast, () => createChangelogEntry({ title, body, version, links: parseLinks(links) })))) return;
                toast.show({ message: "Draft created." });
                setTitle("");
                setBody("");
                setVersion("");
                setLinks("");
                setOpen(false);
              })
            }
          >
            Save draft
          </button>
          <button type="button" className="btn sm ghost" disabled={pending} onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function EntryCard({ entry, canManage, aiDraft }: { entry: ChangelogRow; canManage: boolean; aiDraft: boolean }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(entry.title);
  const [body, setBody] = useState(entry.body);
  const [isPublic, setIsPublic] = useState(entry.isPublic);
  const [version, setVersion] = useState(entry.version ?? "");
  const [links, setLinks] = useState(linksText(entry.links));
  const [pending, start] = useTransition();
  const isPublished = !!entry.publishedAt;

  return (
    <div className="card">
      <div className="card-body col gap-3">
        <div className="row between center" style={{ flexWrap: "wrap", gap: 8 }}>
          <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
            <span className="text-sm fw-med">{entry.title}</span>
            <span className="text-xs muted">{isPublished ? <LocalDate at={entry.publishedAt!} /> : "Draft"}</span>
            {!entry.isPublic && <span className="text-xs muted">· internal</span>}
          </div>
          {canManage && (
            <div className="row gap-2 center">
              {/* An entry that emails no one is only published; the rest
                  are announced from the controls below. */}
              {!isPublished && !entry.audience && (
                <button
                  type="button"
                  className="btn sm"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      const r = await runAction(toast, () => publishEntry(entry.id));
                      if (r) toast.show({ message: publishedMessage(r) });
                    })
                  }
                >
                  Publish
                </button>
              )}
              <button type="button" className="btn sm ghost" disabled={pending} onClick={() => setEditing((v) => !v)}>
                {editing ? "Close" : "Edit"}
              </button>
              <button
                type="button"
                className="btn sm ghost"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    if (!(await confirm({ title: "Delete this entry?", confirmLabel: "Delete" }))) return;
                    if (await runAction(toast, () => deleteChangelogEntry(entry.id))) toast.show({ message: "Deleted." });
                  })
                }
              >
                Delete
              </button>
            </div>
          )}
        </div>

        {editing ? (
          <div className="col gap-3">
            <label className="col gap-1">
              <span className="eyebrow">Title</span>
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} disabled={pending} />
            </label>
            <label className="col gap-1">
              <span className="eyebrow">Body</span>
              <textarea className="input" rows={4} value={body} onChange={(e) => setBody(e.target.value)} disabled={pending} />
            </label>
            <ReleaseFields version={version} setVersion={setVersion} links={links} setLinks={setLinks} disabled={pending} />
            {/* A private initiative's entry is drafted internal; this is how it goes public. */}
            <div className="col gap-1">
              <label className="row gap-2 center text-sm">
                <input
                  type="checkbox"
                  checked={isPublic}
                  onChange={(e) => setIsPublic(e.target.checked)}
                  disabled={pending}
                />
                Public
              </label>
            </div>
            <div className="row gap-2">
              <button
                type="button"
                className="btn sm"
                disabled={pending || !title.trim()}
                onClick={() =>
                  start(async () => {
                    if (!(await runAction(toast, () => updateChangelogEntry(entry.id, { title, body, isPublic, version, links: parseLinks(links) })))) return;
                    toast.show({ message: "Saved." });
                    setEditing(false);
                  })
                }
              >
                Save
              </button>
              {aiDraft && !isPublished && (
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      const r = await runAction(toast, () => draftChangelogBody(entry.id));
                      if (r) setBody(r.body);
                    })
                  }
                >
                  Draft with AI
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {entry.body && (
              <p className="text-sm muted" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                {entry.body}
              </p>
            )}
            <EntryLinks version={entry.version} links={entry.links} />
          </>
        )}

        {canManage && !isPublished && entry.audience && !editing && (
          <AnnounceControls entryId={entry.id} title={entry.title} audience={entry.audience} />
        )}
      </div>
    </div>
  );
}
