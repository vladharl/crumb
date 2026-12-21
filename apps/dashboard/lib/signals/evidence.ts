import "server-only";
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { db, signals } from "@crumb/db";
import { sourceLabel } from "./types";

// Reviews and posts as evidence on requests. Every review, tester note or
// public post that comes in waits in the Inbox under "Not sorted yet" until a
// teammate adds it to a request (it then shows on that request) or dismisses
// it. Crumb's own mirrored requests (kind "crumb") and anything already tied
// to a request never wait there.

export type EvidenceRow = {
  id: string;
  kind: string;
  source: string;
  title: string | null;
  text: string;
  rating: number | null;
  author: string | null;
  url: string | null;
  platform: string | null;
  version: string | null;
  beta: boolean;
  atIso: string;
};

export type UnsortedGroup = { key: string; label: string; total: number; rows: EvidenceRow[] };

const ROWS_PER_GROUP = 5;
const MAX_GROUPS = 8;

const unsorted = (ws: string) => and(
  eq(signals.workspaceId, ws),
  isNull(signals.sortedAt),
  isNull(signals.itemId),
  isNull(signals.evidenceItemId),
  ne(signals.kind, "crumb"),
);

const cols = {
  id: signals.id, kind: signals.kind, title: signals.title, body: signals.body, gist: signals.gist,
  rating: signals.rating, author: signals.author, url: signals.url, platform: signals.platform,
  appVersion: signals.appVersion, channel: signals.channel, occurredAt: signals.occurredAt,
};
type Raw = { [K in keyof typeof cols]: unknown };

function toRow(r: Raw): EvidenceRow {
  const body = String(r.body ?? "");
  const gist = r.gist as string | null;
  return {
    id: r.id as string,
    kind: r.kind as string,
    source: sourceLabel(r.kind as string),
    title: (r.title as string | null) ?? null,
    // Another language: the English gist first, when Crumb AI wrote one.
    text: gist ? `${gist} (${body.length > 160 ? `${body.slice(0, 160)}…` : body})` : body,
    rating: (r.rating as number | null) ?? null,
    author: (r.author as string | null) ?? null,
    url: (r.url as string | null) ?? null,
    platform: (r.platform as string | null) ?? null,
    version: (r.appVersion as string | null) ?? null,
    beta: r.channel === "beta",
    atIso: (r.occurredAt as Date).toISOString(),
  };
}

const PLATFORM: Record<string, string> = { ios: "iOS", android: "Android", web: "Web", other: "Other" };

/** Group label: "iOS 4.2.0", "Android 3.1 (beta)", or the source for posts with no version. */
export function groupLabel(platform: string | null, version: string | null, kind: string): string {
  if (version) return `${PLATFORM[platform ?? ""] ?? platform ?? "App"} ${version}`;
  return sourceLabel(kind);
}

/**
 * What waits in "Not sorted yet": the newest app versions (and sources with no
 * version) first, a few rows each. The total counts every unsorted signal.
 */
export async function loadUnsorted(ws: string): Promise<{ total: number; groups: UnsortedGroup[] }> {
  const where = unsorted(ws);
  const groupKey = sql<string>`coalesce(${signals.platform}, '') || '|' || coalesce(${signals.appVersion}, '') || '|' || case when ${signals.appVersion} is null then ${signals.kind} else '' end`;
  const heads = await db
    .select({ key: groupKey, platform: signals.platform, version: signals.appVersion, kind: sql<string>`min(${signals.kind})`, total: sql<number>`count(*)::int`, last: sql<Date>`max(${signals.occurredAt})` })
    .from(signals)
    .where(where)
    .groupBy(groupKey, signals.platform, signals.appVersion, sql`case when ${signals.appVersion} is null then ${signals.kind} else '' end`)
    .orderBy(desc(sql`max(${signals.occurredAt})`))
    .limit(MAX_GROUPS + 1);
  if (heads.length === 0) return { total: 0, groups: [] };
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(signals).where(where);

  const groups: UnsortedGroup[] = [];
  for (const h of heads.slice(0, MAX_GROUPS)) {
    const rows = await db.select(cols).from(signals)
      .where(and(where, sql`${groupKey} = ${h.key}`))
      .orderBy(desc(signals.occurredAt))
      .limit(ROWS_PER_GROUP);
    groups.push({ key: h.key, label: groupLabel(h.platform, h.version, h.kind), total: h.total, rows: rows.map(toRow) });
  }
  return { total, groups };
}

/** The reviews and posts a request carries as evidence, newest first. */
export async function loadEvidence(ws: string, itemId: string): Promise<EvidenceRow[]> {
  const rows = await db.select(cols).from(signals)
    .where(and(eq(signals.workspaceId, ws), eq(signals.evidenceItemId, itemId)))
    .orderBy(desc(signals.occurredAt))
    .limit(50);
  return rows.map(toRow);
}
