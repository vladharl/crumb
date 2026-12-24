import { rolePerms } from "@/lib/permissions";

/** A workspace_users row as a session carries it: with its built-in role's permissions. */
export const withPerms = <T extends { role: string }>(user: T) => ({ ...user, perms: rolePerms(user.role) });
