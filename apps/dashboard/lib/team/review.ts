import "server-only";
import { dropOwnViews } from "@/lib/views/db";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { accessReviews, db, workspaceUsers } from "@crumb/db";
import { auditAs } from "@/lib/audit-server";
import type { Session } from "@/lib/auth";
import { ALL, can, may, permName } from "@/lib/permissions";
import { hasAccess, permsFor } from "@/lib/permissions-db";
import { changeRole, inTeam, member, NOT_ALLOWED, otherManagers, type Result } from "./access";
import { groupFor } from "./groups";
import { periodOf, type Decision, type RecordRow } from "./types";

// The access review: once a quarter someone keeps, changes or removes each
// person's access, and the answers are saved as a record. Your own access is
// for someone else to decide, unless nobody else can.

type Decisions = Record<string, Decision>;
const no = (error: string) => ({ ok: false as const, error });

export async function openReview(workspaceId: string, period = periodOf(new Date())) {
  const [r] = await db.select().from(accessReviews).where(and(eq(accessReviews.workspaceId, workspaceId), eq(accessReviews.period, period))).limit(1);
  return r ? { ...r, decisions: r.decisions as Decisions } : null;
}

/** Access changed after someone said "keep", so that answer no longer counts. */
export async function dropDecision(workspaceId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await db.update(accessReviews).set({ decisions: sql`${accessReviews.decisions} - ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::text[]` })
    .where(and(eq(accessReviews.workspaceId, workspaceId), isNull(accessReviews.finishedAt)));
}

/** `d`: keep, remove, "role:<key>" to change the role, or null to take the answer back. */
export async function decide(s: Session, id: string, d: string | null, note = ""): Promise<Result> {
  if (!may(s.user, "team.manage")) return no(NOT_ALLOWED);
  const u = await member(s.workspace.id, id);
  if (!u) return no("That person is no longer on the team.");
  if (id === s.user.id && (d !== "keep" && d !== null || (await otherManagers(s.workspace.id, id)).length)) return no("Someone else decides about your access.");
  const period = periodOf(new Date());
  const open = await openReview(s.workspace.id, period);
  if (open?.finishedAt) return no("This review is finished.");
  if (d === null) {
    await dropDecision(s.workspace.id, [id]);
    return { ok: true };
  }
  if (d === "remove" && u.isOwner && !s.user.isOwner) return no("Only an owner can change an owner.");
  const from = (await permsFor({ id })).roleName;
  let entry: Decision = { d: "keep", by: s.user.name, at: new Date().toISOString() };
  if (d.startsWith("role:")) {
    const r = await changeRole(s, id, d.slice(5));
    if (!r.ok) return r;
    entry = { ...entry, d: "change", from, to: (await permsFor({ id })).roleName };
  } else if (d === "remove") entry = { ...entry, d: "remove" };
  else if (d !== "keep") return no("Pick keep, change or remove.");
  const text = note.replace(/\s+/g, " ").trim().slice(0, 300);
  if (text) entry.note = text;
  const saved = await db.insert(accessReviews).values({ workspaceId: s.workspace.id, period, decisions: { [id]: entry } })
    .onConflictDoUpdate({
      target: [accessReviews.workspaceId, accessReviews.period],
      set: { decisions: sql`${accessReviews.decisions} || ${JSON.stringify({ [id]: entry })}::jsonb` },
      setWhere: isNull(accessReviews.finishedAt),
    }).returning({ id: accessReviews.id });
  return saved.length ? { ok: true } : no("This review is finished.");
}

/** Everyone whose access works now: what a review has to cover. */
export const reviewable = (workspaceId: string) =>
  db.select().from(workspaceUsers).where(and(eq(workspaceUsers.workspaceId, workspaceId), hasAccess()));

export async function finish(s: Session): Promise<Result> {
  if (!may(s.user, "team.manage")) return no(NOT_ALLOWED);
  const open = await openReview(s.workspace.id);
  if (!open || open.finishedAt) return no(open ? "This review is finished." : "Decide about each person first.");
  const team = await reviewable(s.workspace.id);
  if (team.some((u) => !open.decisions[u.id])) return no("Some people still need an answer.");
  const out = team.filter((u) => open.decisions[u.id]!.d === "remove");
  const left = team.filter((u) => !out.includes(u));
  if (!left.some((u) => u.isOwner && !u.accessEndsAt)) return no("The workspace must keep at least one owner.");

  const record: RecordRow[] = await Promise.all(team.map(async (u) => {
    const [perms, group] = await Promise.all([permsFor({ id: u.id }), groupFor(s.workspace.id, u.id)]);
    const d = open.decisions[u.id]!;
    return {
      name: u.name, email: u.email, role: perms.roleName, source: group && !u.roleSetHere && !u.isOwner ? `Group ${group.name}` : "Set in Crumb",
      access: ALL.filter((p) => can(perms, p)).map(permName),
      decision: d.d, ...(d.from ? { from: d.from } : {}), by: d.by, at: d.at, ...(d.note ? { note: d.note } : {}),
    };
  }));
  // Saving and removing go together: a saved record never lists a removal that didn't happen.
  const done = await inTeam(s.workspace.id, async (tx) => {
    const [r] = await tx.update(accessReviews).set({ record, finishedAt: new Date(), finishedByName: s.user.name })
      .where(and(eq(accessReviews.id, open.id), isNull(accessReviews.finishedAt), sql`${accessReviews.decisions} = ${JSON.stringify(open.decisions)}::jsonb`))
      .returning({ id: accessReviews.id });
    if (!r) return false;
    for (const u of out) {
      await dropOwnViews(tx, u.id);
      await tx.delete(workspaceUsers).where(eq(workspaceUsers.id, u.id));
    }
    return true;
  });
  if (!done) return no("Someone changed an answer just now. Look again.");
  for (const u of out) {
    await auditAs(s.workspace.id, s.user, { action: "member.removed", target: { type: "member", id: u.id, label: `${u.name} <${u.email}>` }, meta: { role: record.find((r) => r.email === u.email)?.role, review: open.period } });
  }
  const n = (d: Decision["d"]) => record.filter((r) => r.decision === d).length;
  await auditAs(s.workspace.id, s.user, { action: "access.reviewed", target: { type: "review", id: open.id, label: open.period }, meta: { kept: n("keep"), changed: n("change"), removed: n("remove") } });
  return { ok: true };
}

export const finishedReviews = (workspaceId: string) =>
  db.select().from(accessReviews).where(and(eq(accessReviews.workspaceId, workspaceId), isNotNull(accessReviews.finishedAt))).orderBy(desc(accessReviews.finishedAt)).limit(12);
