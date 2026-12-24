import { NextResponse } from "next/server";
import { and, asc, desc, eq, ilike, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { db, accounts, accountUsers, changelogEntries, inboundCaptures, initiatives, items, tags } from "@crumb/db";
import { statusLabel } from "@crumb/ui";
import { getSession } from "@/lib/auth";
import { splitTerms } from "@/lib/fuzzy";
import { likeContains } from "@/lib/like";
import { formatArr } from "@/lib/priority";
import { ALL, can } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";
import { itemsMatching } from "@/lib/search";
import type { PaletteResponse, PaletteResults } from "@/components/CommandPalette";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PER_GROUP = 5;
const EMPTY: PaletteResults = { feedback: [], people: [], accounts: [], initiatives: [], tags: [], changelog: [], captures: [] };

// Search behind the ⌘K palette, in the session's workspace only. Feedback
// matches on any of its text (lib/search: fields, requester, account, tags,
// replies…); requesters by name or email; accounts by name or CRM id;
// initiatives by name, id, description or internal notes; tags by name;
// changelog entries by title or body; pending captures by sender, subject or
// body. Every term must match (AND), and % _ \ in the query match literally.
// The answer also carries what the caller may do, so the palette hides the actions
// they can't take.
export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { workspace, user } = session;

  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 200);
  const terms = splitTerms(q).slice(0, 8);
  const perms = await permsFor(user);
  const allow = ALL.filter((p) => can(perms, p));
  const showArr = can(perms, "arr.view");
  if (terms.length === 0) {
    return NextResponse.json({ allow, ...EMPTY } satisfies PaletteResponse);
  }

  // Each term in at least one of `cols`.
  // Short columns, so ILIKE over the workspace's rows is fast enough; feedback,
  // with its long texts, goes through the search index (lib/search).
  const matchAll = (...cols: Array<AnyColumn | SQL>) =>
    and(...terms.map(t => or(...cols.map(c => ilike(c, likeContains(t))))));
  // "FB-12", "fb12" or "12" names one item; it matches even without the dash
  // and ranks first.
  const m = /^(?:fb-?)?(\d{1,9})$/i.exec(q);
  const exact = m ? `FB-${Number(m[1])}` : null;
  const itemMatch = itemsMatching(workspace.id, terms);

  const [feedback, people, accts, inits, tagRows, notes, caps] = await Promise.all([
    db.select({ shortId: items.shortId, title: items.title, status: items.status })
      .from(items)
      .where(and(eq(items.workspaceId, workspace.id), exact ? or(eq(items.shortId, exact), itemMatch) : itemMatch))
      .orderBy(...(exact ? [desc(sql`${items.shortId} = ${exact}`)] : []), desc(items.createdAt))
      .limit(PER_GROUP),
    db.select({ name: accountUsers.name, email: accountUsers.email, accountId: accounts.id, account: accounts.name })
      .from(accountUsers)
      .innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
      .where(and(eq(accountUsers.workspaceId, workspace.id), matchAll(accountUsers.name, accountUsers.email)))
      .orderBy(asc(accountUsers.name))
      .limit(PER_GROUP),
    db.select({ id: accounts.id, name: accounts.name, arrCents: accounts.arrCents })
      .from(accounts)
      .where(and(eq(accounts.workspaceId, workspace.id), matchAll(accounts.name, accounts.externalCrmId)))
      .orderBy(...(showArr ? [desc(accounts.arrCents), asc(accounts.name)] : [asc(accounts.name)]))
      .limit(PER_GROUP),
    db.select({ id: initiatives.id, shortId: initiatives.shortId, name: initiatives.name })
      .from(initiatives)
      .where(and(eq(initiatives.workspaceId, workspace.id),
        matchAll(initiatives.name, initiatives.shortId, initiatives.description, initiatives.internalNotes)))
      .orderBy(desc(initiatives.updatedAt))
      .limit(PER_GROUP),
    db.select({ name: tags.name })
      .from(tags)
      .where(and(eq(tags.workspaceId, workspace.id), matchAll(tags.name)))
      .orderBy(asc(tags.name))
      .limit(PER_GROUP),
    db.select({ title: changelogEntries.title, publishedAt: changelogEntries.publishedAt })
      .from(changelogEntries)
      .where(and(eq(changelogEntries.workspaceId, workspace.id), matchAll(changelogEntries.title, changelogEntries.body)))
      .orderBy(desc(changelogEntries.createdAt))
      .limit(PER_GROUP),
    db.select({ subject: inboundCaptures.subject, body: inboundCaptures.body, fromName: inboundCaptures.fromName, fromEmail: inboundCaptures.fromEmail, source: inboundCaptures.source })
      .from(inboundCaptures)
      .where(and(eq(inboundCaptures.workspaceId, workspace.id), eq(inboundCaptures.status, "pending"),
        matchAll(inboundCaptures.subject, inboundCaptures.body, inboundCaptures.fromName, inboundCaptures.fromEmail)))
      .orderBy(desc(inboundCaptures.createdAt))
      .limit(PER_GROUP),
  ]);

  return NextResponse.json({
    allow,
    feedback: feedback.map(r => ({ label: r.title, hint: `${r.shortId} · ${statusLabel(r.status)}`, href: `/thread/${r.shortId}` })),
    people: people.map(p => ({ label: p.name || p.email, hint: `${p.email} · ${p.account}`, href: `/accounts/${p.accountId}` })),
    accounts: accts.map(a => ({ label: a.name, hint: a.arrCents > 0 && showArr ? `${formatArr(a.arrCents)} ARR` : undefined, href: `/accounts/${a.id}` })),
    initiatives: inits.map(i => ({ label: i.name, hint: i.shortId, href: `/initiatives/${i.id}` })),
    tags: tagRows.map(t => ({ label: t.name, hint: "Tagged feedback", href: `/inbox?tab=all&q=${encodeURIComponent(t.name)}` })),
    changelog: notes.map(n => ({ label: n.title, hint: n.publishedAt ? "Published" : "Draft", href: "/changelog" })),
    captures: caps.map(c => ({
      label: c.subject || c.body.replace(/\s+/g, " ").slice(0, 80) || "(empty)",
      hint: [c.fromName || c.fromEmail, c.source].filter(Boolean).join(" · "),
      href: "/inbox",
    })),
  } satisfies PaletteResponse);
}
