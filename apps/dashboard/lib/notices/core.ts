// Mass notices: the pure parts (who is skipped and why, the send rate, the
// handoff payloads). Client-safe: no server imports. The DB side is
// lib/notices/db.ts and the senders are lib/notices/handoff.ts.
import type { NoticeConfig } from "@crumb/db";
import { autoNotifiesSubmitter } from "@/lib/feedback/source";
import type { CustomerLang } from "@/lib/email/customer-i18n";

export type NoticeChannel = "email" | "braze" | "sfmc";
export type NoticeAudience = "requesters" | "accounts";
export const NOTICE_STATUSES = ["planned", "progress", "shipped", "declined", "deferred"] as const;

export const CHANNEL_NAMES: Record<NoticeChannel, string> = {
  email: "Email from Crumb",
  braze: "Braze",
  sfmc: "Marketing Cloud",
};

/** What a link to /notices can fill in ahead. A person still checks who gets it and sends. */
export type NoticeStart = { status?: string; audience?: NoticeAudience; channel?: NoticeChannel; message?: string };

export function noticeStart(q: Record<string, unknown>): NoticeStart {
  const one = <T extends string>(v: unknown, of: readonly T[]) => of.find(x => x === v);
  return {
    status: one(q.status, NOTICE_STATUSES),
    audience: one(q.audience, ["requesters", "accounts"] as const),
    channel: one(q.channel, ["email", "braze", "sfmc"] as const),
    message: typeof q.message === "string" ? q.message.slice(0, 2000) : undefined,
  };
}

export const DEFAULT_PER_MINUTE = 600;
export const MAX_PER_MINUTE = 6000;

// Braze takes up to 75 events per /users/track call; Marketing Cloud up to 100
// contacts per /interaction/v1/async/events call.
export const BRAZE_BATCH = 75;
export const SFMC_BATCH = 100;

export function perMinute(c: NoticeConfig | null | undefined): number {
  const n = Math.floor(Number(c?.perMinute));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_PER_MINUTE) : DEFAULT_PER_MINUTE;
}

export function channelsReady(c: NoticeConfig | null | undefined): NoticeChannel[] {
  const out: NoticeChannel[] = ["email"];
  if (c?.braze?.restUrl && c.braze.apiKey && c.braze.eventName) out.push("braze");
  if (c?.sfmc?.subdomain && c.sfmc.clientId && c.sfmc.clientSecret && c.sfmc.eventKey) out.push("sfmc");
  return out;
}

export type SkipReason = "source" | "no_email" | "unsubscribed" | "muted" | "blocked";

export const SKIP_TEXT: Record<SkipReason, string> = {
  source: "Their request didn't come from the widget or portal",
  no_email: "No email address",
  unsubscribed: "Unsubscribed",
  muted: "Turned off status emails",
  blocked: "Blocked as spam",
};

// Why a person gets nothing, or null when they get the notice. Email only goes
// to people who asked through the widget or portal (the same rule as a single
// status email) or, for the accounts audience, to their teammates, who are
// told about the notice's request. A handoff tool keeps its own consent, so
// the source rule doesn't apply there; Crumb's unsubscribes still do.
export function skipReason(p: {
  channel: NoticeChannel;
  email: string | null;
  ownSource: string | null | undefined; // undefined: not a requester
  unsubscribedAll: boolean;
  notifyStatus: boolean;
  blocked: boolean;
  emailOthers?: boolean; // workspaces.email_other_sources
}): SkipReason | null {
  const email = p.email?.trim().toLowerCase() ?? "";
  if (p.blocked) return "blocked";
  if (!email || email.endsWith(".invalid") || !email.includes("@")) return "no_email";
  if (p.unsubscribedAll) return "unsubscribed";
  if (!p.notifyStatus) return "muted";
  if (p.channel === "email" && p.ownSource !== undefined && !autoNotifiesSubmitter(p.ownSource, p.emailOthers)) return "source";
  return null;
}

// How many to send this run: what is left of this minute's budget across the
// workspace's notices, never below zero.
export function budget(perMin: number, sentLastMinute: number): number {
  return Math.max(0, perMin - sentLastMinute);
}

export type HandoffPerson = {
  email: string;
  name: string;
  lang: CustomerLang;
  accountName: string;
  asked: boolean;
};

export type HandoffNotice = {
  shortId: string;
  title: string;
  toStatus: string;
  message: string | null;
  url: string | null;
  workspace: string;
};

// Braze /users/track: one custom event per person, found by email. The
// prioritization picks the profile when several share an address. Docs:
// https://www.braze.com/docs/api/endpoints/user_data/post_user_track
export function brazeBody(eventName: string, n: HandoffNotice, people: HandoffPerson[], now: Date) {
  return {
    events: people.map((p) => ({
      email: p.email,
      prioritization: ["identified", "most_recently_updated"],
      name: eventName,
      time: now.toISOString(),
      properties: {
        request_id: n.shortId,
        request_title: n.title,
        status: n.toStatus,
        message: n.message ?? "",
        url: n.url ?? "",
        language: p.lang,
        account: p.accountName,
        asked: p.asked,
        workspace: n.workspace,
      },
    })),
  };
}

// Marketing Cloud /interaction/v1/async/events: up to 100 contacts into the
// journey whose entry event has this key. The contact key is the email.
// Docs: https://developer.salesforce.com/docs/marketing/marketing-cloud/references/mc_rest_interaction/enterContactsIntoJourneyInBatches.html
export function sfmcBody(eventKey: string, n: HandoffNotice, people: HandoffPerson[]) {
  return {
    eventDefinitionKey: eventKey,
    members: people.map((p) => ({
      contactKey: p.email,
      data: {
        EmailAddress: p.email,
        Name: p.name,
        RequestId: n.shortId,
        RequestTitle: n.title,
        Status: n.toStatus,
        Message: n.message ?? "",
        Url: n.url ?? "",
        Language: p.lang,
        Account: p.accountName,
        Asked: p.asked,
      },
    })),
  };
}

export function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

// Braze REST URLs look like https://rest.iad-01.braze.com; Marketing Cloud
// subdomains are the 28-character tenant prefix. Only https hosts under the
// vendors' own domains pass, so a pasted value can't point Crumb elsewhere.
export function cleanBrazeUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:") return null;
    if (!/^rest\.[a-z0-9-]+\.braze\.(com|eu)$/i.test(u.hostname)) return null;
    return `https://${u.hostname.toLowerCase()}`;
  } catch {
    return null;
  }
}

export function cleanSfmcSubdomain(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\.(auth|rest)\.marketingcloudapis\.com.*$/, "");
  return /^[a-z0-9-]{6,40}$/.test(s) ? s : null;
}
