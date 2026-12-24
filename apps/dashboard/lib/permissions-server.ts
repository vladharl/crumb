import "server-only";
import * as React from "react";
import { getActiveSession } from "./server";
import type { Perms, Permission } from "./permissions";
import { permsFor } from "./permissions-db";

export { permsFor, keyPerms } from "./permissions-db";

// React's per-request cache. Unit tests run outside a server render, where
// React has no cache, so the plain function stands in there.
const cache: typeof React.cache = typeof React.cache === "function" ? React.cache : (fn) => fn;

/** The signed-in teammate's permissions, read once per request. */
export const getPerms = cache(async (): Promise<Perms> => {
  const { user } = await getActiveSession();
  return user.perms ?? permsFor(user);
});

/** Throws "forbidden" when the signed-in teammate lacks `perm`. */
export async function requirePerm(perm: Permission): Promise<void> {
  const p = await getPerms();
  if (p.deny.has(perm)) throw Object.assign(new Error("forbidden"), { code: "forbidden" });
}

