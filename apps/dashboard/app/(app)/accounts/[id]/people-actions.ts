"use server";

import { may } from "@/lib/permissions";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, accountUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { log } from "@/lib/log";
import { loadPerson, type PersonDetails } from "@/lib/person";
import { normalizeLang } from "@/lib/email/customer-i18n";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One person's details, read when their row is opened.
export async function getPerson(accountUserId: string): Promise<{ ok: true; person: PersonDetails } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession({ demoReads: true });
  if (typeof accountUserId !== "string" || !UUID_RE.test(accountUserId)) return { ok: false, error: "not_found" };
  const person = await loadPerson(workspace, accountUserId);
  return person ? { ok: true, person: may(user, "recordings.view") ? person : { ...person, replays: [] } } : { ok: false, error: "not_found" };
}

// Take back a spam mark's block (account_users.blocked_at, set by Mark as spam
// in lib/items/delete.ts) once its Undo is gone: their new feedback and email
// replies are taken again. What was deleted stays deleted. Admin only, like
// the mark; scoped to the session's workspace.
export async function unblockPerson(accountUserId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "settings.manage")) return { ok: false, error: "admin_only" };
  if (typeof accountUserId !== "string" || !UUID_RE.test(accountUserId)) return { ok: false, error: "not_found" };

  const [row] = await db
    .update(accountUsers)
    .set({ blockedAt: null })
    .where(and(eq(accountUsers.workspaceId, workspace.id), eq(accountUsers.id, accountUserId)))
    .returning({ accountId: accountUsers.accountId });
  if (!row) return { ok: false, error: "not_found" };

  log.info("submitter unblocked", { scope: "crumb/items", workspaceId: workspace.id, byWorkspaceUserId: user.id, accountUserId });
  revalidatePath(`/accounts/${row.accountId}`);
  return { ok: true };
}

// The language this person's customer emails go out in. "" clears it (back
// to the widget's browser language, then detection). Admins and PMs.
export async function setPersonLang(accountUserId: string, lang: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "customers.edit")) return { ok: false, error: "forbidden" };
  if (typeof accountUserId !== "string" || !UUID_RE.test(accountUserId)) return { ok: false, error: "not_found" };
  const locale = lang === "" ? null : normalizeLang(lang);
  if (lang !== "" && !locale) return { ok: false, error: "bad_locale" };
  const [row] = await db
    .update(accountUsers)
    .set({ locale })
    .where(and(eq(accountUsers.workspaceId, workspace.id), eq(accountUsers.id, accountUserId)))
    .returning({ accountId: accountUsers.accountId });
  if (!row) return { ok: false, error: "not_found" };
  revalidatePath(`/accounts/${row.accountId}`);
  return { ok: true };
}
