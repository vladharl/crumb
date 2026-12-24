// What a teammate may do. The built-in role (admin, pm, viewer) sets the
// base; a custom role (custom_roles) starts from one of those and takes
// permissions away. Pure and client-safe: the settings UI lists these.

export const DENIABLE = [
  { key: "arr.view",        label: "See ARR",              hint: "Dollar amounts show as hidden, and nothing sorts or ranks by revenue." },
  { key: "data.export",     label: "Export data",          hint: "CSV downloads and the security log export." },
  { key: "accounts.import", label: "Import account data",  hint: "Accounts > Import data." },
] as const;

export type Permission = (typeof DENIABLE)[number]["key"];
export const isPermission = (s: string): s is Permission => DENIABLE.some((d) => d.key === s);

export const BASE_ROLES = [
  { value: "admin",  label: "Admin" },
  { value: "pm",     label: "PM" },
  { value: "viewer", label: "Viewer" },
] as const;
export type BaseRole = (typeof BASE_ROLES)[number]["value"];
export const isBaseRole = (s: string): s is BaseRole => BASE_ROLES.some((r) => r.value === s);

export type Perms = { role: BaseRole; roleName: string; deny: ReadonlySet<Permission> };

/** Whether `p` allows `perm`. Built-in roles allow every deniable permission. */
export const can = (p: Perms, perm: Permission) => !p.deny.has(perm);

/**
 * Whether `p` may hand out a role that denies `next`: nobody gives access they
 * lack. `had` is what the person's role denies now, so access they already
 * have is not in the way of a change.
 */
export const mayGrant = (p: Pick<Perms, "deny">, next: Iterable<string>, had?: Iterable<string>): boolean => {
  const denied = new Set(next);
  const before = had && new Set(had);
  return [...p.deny].every((d) => denied.has(d) || (before ? !before.has(d) : false));
};
export const GRANT_ERROR = "You can only give access that your own role has.";
