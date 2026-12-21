import type { LineConfig } from "@crumb/db";

// Crumb Line's settings (workspaces.line). Pure, so the settings page, the
// public chat and the tests share one reading of the stored value.

export type Line = {
  enabled: boolean;
  greeting: string;
  safetyEmails: string[];
  accountName: string;
  dailyCap: number;
  salesContact: string | null;
  supportContact: string | null;
};

export const DEFAULT_GREETING = "Hi! Tell me what's working or what's getting in your way, in your own words.";
export const DEFAULT_ACCOUNT = "Crumb Line callers";
export const DEFAULT_DAILY_CAP = 200;
export const MAX_DAILY_CAP = 5000;

// A conversation goes to a person after this many customer messages, and the
// agent asks at most this many follow-up questions before it files.
export const MAX_CUSTOMER_TURNS = 8;
export const MAX_ASKS = 2;
export const MAX_MESSAGE = 2000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// An email address or an https link, as typed in Settings. Anything else is
// dropped: the assistant shows this text to customers word for word.
export function readContact(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > 200) return null;
  if (EMAIL_RE.test(s) && !/[<>"'\s]/.test(s)) return s.toLowerCase();
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch { return null; }
}

export function readLine(raw: LineConfig | null | undefined): Line {
  const v = raw ?? {};
  const cap = Number(v.dailyCap);
  return {
    enabled: v.enabled === true,
    greeting: typeof v.greeting === "string" && v.greeting.trim() ? v.greeting.trim().slice(0, 300) : DEFAULT_GREETING,
    safetyEmails: Array.isArray(v.safetyEmails)
      ? [...new Set(v.safetyEmails.filter((e): e is string => typeof e === "string").map(e => e.trim().toLowerCase()).filter(e => EMAIL_RE.test(e)))].slice(0, 10)
      : [],
    accountName: typeof v.accountName === "string" && v.accountName.trim() ? v.accountName.trim().slice(0, 120) : DEFAULT_ACCOUNT,
    dailyCap: Number.isFinite(cap) && cap > 0 ? Math.min(Math.floor(cap), MAX_DAILY_CAP) : DEFAULT_DAILY_CAP,
    salesContact: readContact(v.salesContact),
    supportContact: readContact(v.supportContact),
  };
}

// What the settings form saves: only the fields a teammate can change.
export function toStored(l: Line): LineConfig {
  return {
    enabled: l.enabled,
    greeting: l.greeting === DEFAULT_GREETING ? null : l.greeting,
    safetyEmails: l.safetyEmails,
    accountName: l.accountName === DEFAULT_ACCOUNT ? null : l.accountName,
    dailyCap: l.dailyCap,
    salesContact: readContact(l.salesContact),
    supportContact: readContact(l.supportContact),
  };
}
