// What a teammate may do. A built-in role (owner, admin, pm, support, viewer)
// or a custom one (custom_roles) allows a set of permissions; extra access
// (access_grants) adds to one person for a while. Everyone in a workspace can
// see requests, the roadmap, customers and reports, so only what goes beyond
// that is a permission. Pure and client-safe: the settings UI lists these.

export const GROUPS = ["Everyday work", "Sensitive data", "Admin"] as const;

type Def = { key: string; group: 0 | 1 | 2; label: string; hint?: string; level?: true };
export const PERMISSIONS = [
  // `level`: without it the person still sees the page, so the UI says See or Edit.
  { key: "requests.edit",      group: 0, label: "Requests", hint: "Edit includes replying to customers.", level: true },
  { key: "roadmap.edit",       group: 0, label: "Roadmap", level: true },
  { key: "customers.edit",     group: 0, label: "Customers", level: true },
  { key: "accounts.import",    group: 0, label: "Import customers" },
  { key: "arr.view",           group: 1, label: "See ARR", hint: "Without it ARR is gone everywhere: pages, AI answers, emails, downloads, API keys and connected apps." },
  { key: "data.export",        group: 1, label: "Download data" },
  { key: "recordings.view",    group: 1, label: "Watch session recordings", hint: "Shows a customer's screen." },
  { key: "phi.open",           group: 1, label: "Open hidden health information", hint: "Asks for a reason each time." },
  { key: "rules.manage",       group: 2, label: "Change automation rules" },
  { key: "fixes.approve",      group: 2, label: "Approve other people's AI code fixes", hint: "Whoever starts a fix can't approve it." },
  { key: "connections.manage", group: 2, label: "Manage connections" },
  { key: "keys.create",        group: 2, label: "Create API keys", hint: "A key can do no more than its maker, and stops when they leave." },
  { key: "settings.manage",    group: 2, label: "Change workspace settings", hint: "Includes branding, fields and deleting requests." },
  { key: "team.manage",        group: 2, label: "Manage team and roles", hint: "They can only give access they have, and never change their own." },
  { key: "billing.manage",     group: 2, label: "Manage billing" },
  { key: "security.manage",    group: 2, label: "Change sign-in and privacy", hint: "Includes the security log." },
] as const satisfies readonly Def[];

export type Permission = (typeof PERMISSIONS)[number]["key"];
export const ALL: readonly Permission[] = PERMISSIONS.map((p) => p.key);
export const isPermission = (s: string): s is Permission => (ALL as readonly string[]).includes(s);
export const permission = (k: Permission): Def => PERMISSIONS.find((p) => p.key === k)!;
/** What one cell says: Edit or See for everyday work, Yes or No for the rest. */
export const permWord = (k: Permission, on: boolean) => (permission(k).level ? (on ? "Edit" : "See") : on ? "Yes" : "No");
/** The permission as an action, for sentences: "Edit roadmap", "See ARR". */
export const permName = (k: Permission) => (permission(k).level ? `Edit ${permission(k).label.toLowerCase()}` : permission(k).label);

const without = (...no: Permission[]) => ALL.filter((p) => !no.includes(p));
export const BUILT_IN = [
  { value: "owner",   label: "Owner",   allow: ALL },
  { value: "admin",   label: "Admin",   allow: without("phi.open", "billing.manage") },
  { value: "pm",      label: "PM",      allow: ["requests.edit", "roadmap.edit", "customers.edit", "accounts.import", "arr.view", "data.export", "recordings.view", "fixes.approve"] },
  { value: "support", label: "Support", allow: ["requests.edit", "recordings.view"] },
  { value: "viewer",  label: "Viewer",  allow: [] },
] as const satisfies readonly { value: string; label: string; allow: readonly Permission[] }[];
export type RoleValue = (typeof BUILT_IN)[number]["value"];
export const isBuiltIn = (s: string): s is RoleValue => BUILT_IN.some((r) => r.value === s);
export const roleLabel = (s: string) => BUILT_IN.find((r) => r.value === s)?.label ?? "Viewer";
/** An unknown role gets a viewer's access, never more. */
export const builtInAllow = (s: string): readonly Permission[] => BUILT_IN.find((r) => r.value === s)?.allow ?? [];

/**
 * What a custom role allows. Roles made before `allow` existed kept a base
 * role and a list of what it took away; those limits still hold.
 */
export function customAllow(r: { baseRole: string; deny: readonly string[]; allow?: readonly string[] | null }): Permission[] {
  const from = r.allow ?? builtInAllow(r.baseRole).filter((p) => !r.deny.includes(p));
  return from.filter(isPermission);
}

/** What is not allowed, which is how `Perms` carries access. */
export const denied = (allow: Iterable<string>): Set<Permission> => {
  const a = new Set(allow);
  return new Set(ALL.filter((p) => !a.has(p)));
};

export type Perms = { role: string; roleName: string; deny: ReadonlySet<Permission> };

/** A built-in role as it comes, for work that no signed-in person does. */
export const rolePerms = (role: string): Perms => ({ role, roleName: roleLabel(role), deny: denied(builtInAllow(role)) });

/** Whether `p` allows `perm`. */
export const can = (p: Pick<Perms, "deny">, perm: Permission) => !p.deny.has(perm);

type Who = { role: string; customRoleId?: string | null; perms: Pick<Perms, "deny"> | null };
/**
 * Whether this teammate may do `perm`. Sessions and API keys carry `perms`.
 * A workspace can change its roles, so a row without `perms` needs permsFor
 * first. The type asks for it; the built-in role is only a last resort.
 */
export function may(u: Who | null | undefined, perm: Permission): boolean {
  if (!u) return false;
  if (u.perms) return can(u.perms, perm);
  return !u.customRoleId && builtInAllow(u.role).includes(perm);
}

/**
 * Whether `p` may hand out a role that denies `next`: nobody gives access they
 * lack. `had` is what the person is denied now, so access they already have is
 * not in the way of a change.
 */
export const mayGrant = (p: Pick<Perms, "deny">, next: Iterable<string>, had?: Iterable<string>): boolean => {
  const no = new Set(next);
  const before = had && new Set(had);
  return [...p.deny].every((d) => no.has(d) || (before ? !before.has(d) : false));
};
export const GRANT_ERROR = "You can only give access that your own role has.";
