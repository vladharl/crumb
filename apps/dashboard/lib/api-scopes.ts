// What an API key may do. Pure and client-safe: the API keys page lists these.
// A key also acts as the teammate who made it, so it can never do more than
// that teammate's live role (and custom role) allows.

export const SCOPES = [
  { key: "read",  label: "Read",  hint: "List and read requests, the roadmap and accounts." },
  { key: "write", label: "Write", hint: "Create requests, reply, change status, assign, import account data." },
  { key: "admin", label: "Admin", hint: "Read the security log. Needs an admin as the key's owner." },
  { key: "settings", label: "Settings", hint: "Change settings, connections, team and privacy, and delete requests, as far as your role goes." },
] as const;

export type Scope = (typeof SCOPES)[number]["key"];
export const isScope = (s: string): s is Scope => SCOPES.some((x) => x.key === s);

/** The choices on the API keys page, each a set of scopes. */
export const SCOPE_PRESETS = [
  { value: "read",             label: "Read only",       scopes: ["read"] },
  { value: "read,write",       label: "Read and write",  scopes: ["read", "write"] },
  // What "Full admin" was before MCP could change settings. Those keys gain nothing.
  { value: "read,write,admin", label: "Read, write and security log", scopes: ["read", "write", "admin"] },
  { value: "read,write,admin,settings", label: "Full admin", scopes: ["read", "write", "admin", "settings"] },
] as const satisfies ReadonlyArray<{ value: string; label: string; scopes: readonly Scope[] }>;

/** A stored scope list, cleaned: known scopes only, in SCOPES order. */
export function normalizeScopes(raw: readonly string[] | null | undefined): Scope[] {
  const set = new Set((raw ?? []).filter(isScope));
  return SCOPES.map((s) => s.key).filter((k) => set.has(k));
}

export const hasScope = (key: { scopes: readonly string[] }, scope: Scope) => key.scopes.includes(scope);

/** "Read and write", "Read only", or the scopes joined. */
export function scopeLabel(scopes: readonly string[]): string {
  const v = normalizeScopes(scopes).join(",");
  return SCOPE_PRESETS.find((p) => p.value === v)?.label ?? (v || "No access");
}
