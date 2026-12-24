import "server-only";
import { eq, sql, type SQL } from "drizzle-orm";
import { db, items, workspaces, type Workspace } from "@crumb/db";
import { hasFeature } from "@/lib/entitlements";
import { redactText, type RedactResult } from "./redact";

// Workspace privacy settings applied on the intake paths: which AI may run
// for an item's source, and what redaction strips from customer text before
// it is stored or sent to AI. The settings live on the workspace row
// (ai_disabled, ai_off_sources, ai_fallback_disabled, redact_kinds) and are
// edited on Settings > Privacy and AI.

// Source keys an admin can turn AI off for. "native" stands for the widget,
// the dashboard and the API, whose items carry no source.
export const AI_SOURCES = [
  { key: "native", label: "Widget, dashboard and API" },
  { key: "email", label: "Forwarded email" },
  { key: "line", label: "Chat assistant (the one customers talk to)" },
  { key: "slack", label: "Slack" },
  { key: "mcp", label: "AI assistants (MCP)" },
  { key: "extension", label: "Browser extension" },
  { key: "gong", label: "Gong" },
  { key: "zendesk", label: "Zendesk" },
  { key: "intercom", label: "Intercom" },
  { key: "freshdesk", label: "Freshdesk" },
  { key: "freshchat", label: "Freshchat" },
  { key: "pendo", label: "Pendo" },
  { key: "qualtrics", label: "Qualtrics" },
  { key: "github", label: "GitHub community" },
  { key: "discord", label: "Discord" },
  { key: "appstore", label: "App Store and TestFlight" },
  { key: "googleplay", label: "Google Play" },
  { key: "reddit", label: "Reddit" },
  { key: "x", label: "X" },
  { key: "discourse", label: "Discourse" },
] as const;
export type AiSourceKey = (typeof AI_SOURCES)[number]["key"];

export function sourceKey(source: string | null | undefined): string {
  return !source || source === "widget" ? "native" : source;
}

export type PrivacyFields = Pick<Workspace, "planId" | "subscriptionStatus" | "trialEndsAt" | "aiDisabled" | "aiOffSources">;

// May AI run on an item or record from this source? The plan must include AI
// (hasFeature, which also honours ai_disabled), and the source must not be
// on the workspace's off list.
export function aiAllowedFor(ws: PrivacyFields, source: string | null | undefined): boolean {
  if (!hasFeature(ws, "ai")) return false;
  return !(ws.aiOffSources ?? []).includes(sourceKey(source));
}

/**
 * The same off list as a condition on a query over items, for AI paths that
 * read stored requests in bulk. Undefined when no source is off.
 */
export function aiSourceFilter(off: string[] | null | undefined, col: SQL | typeof items.source = items.source): SQL | undefined {
  if (!off?.length) return undefined;
  const key = sql`coalesce(nullif(nullif(${col}, ''), 'widget'), 'native')`;
  return sql`${key} not in (${sql.join(off.map(s => sql`${s}`), sql`, `)})`;
}

export async function privacyFields(workspaceId: string): Promise<Pick<Workspace, "aiDisabled" | "aiOffSources" | "redactKinds">> {
  const [row] = await db
    .select({ aiDisabled: workspaces.aiDisabled, aiOffSources: workspaces.aiOffSources, redactKinds: workspaces.redactKinds })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return row ?? { aiDisabled: false, aiOffSources: null, redactKinds: [] };
}

export function redactFor(ws: Pick<Workspace, "redactKinds">, text: string): string {
  return redactText(text, ws.redactKinds).text;
}

export function redactNullable(ws: Pick<Workspace, "redactKinds">, text: string | null): string | null {
  return text == null ? null : redactText(text, ws.redactKinds).text;
}

// A pulled connector record with its subject and text redacted, so neither
// the extraction model nor the stored capture sees what redaction removes.
export function redactRecord<T extends { subject: string | null; text: string }>(ws: Pick<Workspace, "redactKinds">, record: T): T {
  return { ...record, subject: redactNullable(ws, record.subject), text: redactFor(ws, record.text) };
}

/**
 * Text a team member writes (a reply or a note). Only a workspace with health
 * information protection on redacts it: there, nothing typed into Crumb may
 * hold PHI, whoever typed it. Other workspaces keep team text as written.
 */
export function redactTeamText(ws: Pick<Workspace, "redactKinds">, text: string): string {
  return (ws.redactKinds ?? []).includes("phi") ? redactFor(ws, text) : text;
}

/** A URL with its query and hash dropped (they can carry a patient id). */
export function stripUrlQuery(url: string | null): string | null {
  if (!url) return url;
  try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return null; }
}

export type { RedactResult };
