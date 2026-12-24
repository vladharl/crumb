import type { Permission } from "@/lib/permissions";

// What Settings > Team & roles shows. Client-safe.

export type RoleView = {
  /** "owner" | "admin" | "pm" | "support" | "viewer" | "custom:<id>" */
  key: string;
  name: string;
  allow: Permission[];
  custom: boolean;
};

export type GrantView = { perm: Permission; by: string; at: string; until: string | null };

export type MemberView = {
  id: string;
  name: string;
  email: string;
  initials: string;
  roleKey: string;
  /** The identity provider's group that set the role, or null. */
  group: string | null;
  /** The group whose role was replaced in Crumb: it can be given back. */
  wasGroup: string | null;
  /** Who invited them, or null when nobody did or it isn't known. */
  invitedBy: string | null;
  /** When they last signed in. Null: never. */
  seen: string | null;
  pending: boolean;
  off: boolean;
  endsAt: string | null;
  /** Their email is at another company's address. */
  outside: boolean;
  extra: GrantView[];
  keys: string[];
  apps: string[];
  openRequests: number;
  /** Their access changed after the last finished review. */
  changed: boolean;
};

export type RequestView = { id: string; memberId: string; name: string; perm: Permission; days: number | null; why: string; at: string };

export type Decision = { d: "keep" | "change" | "remove"; by: string; at: string; note?: string; from?: string; to?: string };

export type RecordRow = { name: string; email: string; role: string; source: string; access: string[]; decision: Decision["d"]; from?: string; by: string; at: string; note?: string };

export type ReviewView = { id: string; period: string; finishedAt: string; finishedBy: string; rows: RecordRow[] };

export type HistoryRow = { id: string; at: string; by: string; text: string; memberId: string | null; reviewId: string | null };

export type TeamView = {
  me: string;
  iAmOwner: boolean;
  /** What I may do, so I never see a choice I can't make. */
  mine: Permission[];
  readOnly: boolean;
  members: MemberView[];
  roles: RoleView[];
  requests: RequestView[];
  period: string;
  /** This quarter's review is done. */
  finished: boolean;
  decisions: Record<string, Decision>;
  reviews: ReviewView[];
  history: HistoryRow[];
};

/** How long extra access can last. */
export const LENGTHS = [
  { value: "1", label: "1 day" },
  { value: "7", label: "1 week" },
  { value: "30", label: "1 month" },
  { value: "90", label: "3 months" },
  { value: "", label: "No end date" },
] as const;
export const lengthDays = (v: string): number | null => (LENGTHS.some((l) => l.value === v) && v ? Number(v) : null);
export const lengthLabel = (days: number | null) => LENGTHS.find((l) => l.value === (days ? String(days) : ""))?.label ?? `${days} days`;

/** "2026-Q4" as people say it. */
export const periodLabel = (p: string) => p.replace(/^(\d+)-(Q\d)$/, "$2 $1");
export const periodOf = (d: Date) => `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
