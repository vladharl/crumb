import { isPermission, permName, roleLabel } from "@/lib/permissions";
import { formatDate } from "@/lib/timefmt";
import { periodLabel } from "./types";

// Team changes from the security log, as sentences. Pure.

export const TEAM_ACTIONS = [
  "member.invited", "member.role_changed", "member.role_given_back", "member.end_date_changed", "member.removed",
  "access.granted", "access.ended", "access.requested", "access.declined", "access.reviewed",
  "role.created", "role.updated", "role.deleted",
  "scim.user_created", "scim.user_deactivated", "scim.user_reactivated", "sso.user_provisioned",
] as const;

type Event = { action: string; actorLabel: string; targetLabel: string | null; meta: Record<string, unknown> };

/** "Lina Rivers <lina@x.com>" is Lina Rivers. */
export const nameOf = (label: string | null) => (label ?? "").replace(/\s*<[^>]*>$/, "") || "someone";
const perm = (v: unknown) => (typeof v === "string" && isPermission(v) ? permName(v) : String(v ?? ""));
const list = (v: unknown) => (Array.isArray(v) ? v.map(perm).join(", ") : "");
const day = (v: unknown) => (typeof v === "string" ? formatDate(v, { utc: true }) : null);
// Older entries kept a built-in role by its key ("pm").
const role = (v: unknown) => (typeof v !== "string" ? "" : ["owner", "admin", "pm", "support", "viewer"].includes(v) ? roleLabel(v) : v);

/** What happened, to follow the name of who did it. */
export function sentence(e: Event): string {
  const who = nameOf(e.targetLabel);
  const m = e.meta;
  const until = day(m.until) ? ` until ${day(m.until)}` : "";
  switch (e.action) {
    case "member.invited": return m.resent ? `sent ${who} a new invite link` : `invited ${who}${role(m.role) ? ` as ${role(m.role)}` : ""}${until}`;
    case "member.role_changed": return `changed ${who} from ${role(m.from)} to ${role(m.to)}${m.extra_ended ? " and took back their extra access" : ""}`;
    case "member.role_given_back": return `gave ${who}'s role back to the group ${String(m.group ?? "")}: ${role(m.from)} to ${role(m.to)}`;
    case "member.end_date_changed": return until ? `set ${who}'s access to end on ${day(m.until)}` : `took away ${who}'s end date`;
    case "member.removed": return `removed ${who}`;
    case "access.granted": return `gave ${who} “${perm(m.permission)}”${until}${m.asked ? ", as asked" : ""}`;
    case "access.ended": return `took “${perm(m.permission)}” back from ${who}`;
    case "access.requested": return `asked for “${perm(m.permission)}”: ${String(m.why ?? "")}`;
    case "access.declined": return `declined “${perm(m.permission)}” for ${who}`;
    case "access.reviewed": return `finished the ${periodLabel(e.targetLabel ?? "")} access review: ${Number(m.kept)} kept, ${Number(m.changed)} changed, ${Number(m.removed)} removed`;
    case "role.created": return `added the role ${who}`;
    case "role.updated": {
      const parts = [list(m.on) && `on: ${list(m.on)}`, list(m.off) && `off: ${list(m.off)}`].filter(Boolean);
      return `changed the role ${who}${parts.length ? ` (${parts.join(". ")})` : ""}`;
    }
    case "role.deleted": return `deleted the role ${who}`;
    case "scim.user_created": case "sso.user_provisioned": return `added ${who}`;
    case "scim.user_deactivated": return `turned off ${who}`;
    case "scim.user_reactivated": return `turned ${who} back on`;
    default: return e.action;
  }
}
