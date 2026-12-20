// Client-safe list of security audit actions and how people read them.
// The server writes them (lib/audit.ts); Settings > Security log shows them.

export const AUDIT_ACTIONS = {
  "auth.signed_in":          "Signed in",
  "auth.signed_out":         "Signed out",
  "member.invited":          "Invited a teammate",
  "member.role_changed":     "Changed a role",
  "member.removed":          "Removed a teammate",
  "role.created":            "Added a role",
  "role.updated":            "Changed a role's permissions",
  "role.deleted":            "Deleted a role",
  "api_key.created":         "Created an API key",
  "api_key.revoked":         "Revoked an API key",
  "oauth_app.created":       "Registered an OAuth app",
  "oauth_app.deleted":       "Deleted an OAuth app",
  "oauth.granted":           "Connected an app",
  "oauth.revoked":           "Disconnected an app",
  "webhook.created":         "Added a webhook",
  "webhook.updated":         "Changed a webhook",
  "webhook.deleted":         "Deleted a webhook",
  "field.created":           "Added a custom field",
  "field.updated":           "Changed a custom field",
  "field.deleted":           "Deleted a custom field",
  "accounts.imported":       "Imported account data",
  "data.exported":           "Exported data",
  "audit.exported":          "Exported the security log",
} as const;

export type AuditAction = keyof typeof AUDIT_ACTIONS;
export const isAuditAction = (s: string): s is AuditAction => s in AUDIT_ACTIONS;
export const auditLabel = (a: string) => (isAuditAction(a) ? AUDIT_ACTIONS[a] : a);
