"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth";
import { originFromHeaders } from "@/lib/origin";
import * as access from "@/lib/team/access";
import { decide, finish } from "@/lib/team/review";

// Settings > Team & roles. The rules live in lib/team/access.ts.

export type { InviteResult, Result } from "@/lib/team/access";

// Someone's role can change what any page shows them, so nothing stays cached.
async function done<T extends { ok: boolean }>(r: T | Promise<T>): Promise<T> {
  const out = await r;
  if (out.ok) revalidatePath("/", "layout");
  return out;
}

export async function inviteTeammate(input: { email: string; name: string; role: string; ends: string }) {
  return done(access.invite(await requireSession(), input, originFromHeaders(await headers())));
}
export async function resendInvite(id: string) {
  return done(access.resend(await requireSession(), id, originFromHeaders(await headers())));
}
export async function changeRole(id: string, role: string, takeBack = false) {
  return done(access.changeRole(await requireSession(), id, role, takeBack));
}
export async function giveRoleBack(id: string) {
  return done(access.giveBack(await requireSession(), id));
}
export async function setEndDate(id: string, day: string) {
  return done(access.setEnd(await requireSession(), id, day || null));
}
export async function removeMember(id: string, requestsTo: string) {
  return done(access.remove(await requireSession(), id, requestsTo || null));
}
export async function giveExtra(id: string, perm: string, length: string) {
  return done(access.giveExtra(await requireSession(), id, perm, length));
}
export async function takeExtra(id: string, perm: string) {
  return done(access.takeExtra(await requireSession(), id, perm));
}
export async function askForAccess(perm: string, length: string, why: string) {
  return done(access.askFor(await requireSession(), perm, length, why));
}
export async function answerRequest(id: string, yes: boolean) {
  return done(access.decideRequest(await requireSession(), id, yes));
}
export async function addRole(name: string, allow: string[]) {
  return done(access.addRole(await requireSession(), { name, allow }));
}
export async function saveRole(key: string, allow: string[]) {
  return done(access.saveRole(await requireSession(), key, allow));
}
export async function deleteRole(key: string) {
  return done(access.deleteRole(await requireSession(), key));
}
export async function decideAccess(id: string, decision: string | null, note = "") {
  return done(decide(await requireSession(), id, decision, note));
}
export async function finishReview() {
  return done(finish(await requireSession()));
}
/** Keeps several people at once in the access review. */
export async function keepAll(ids: string[]) {
  const s = await requireSession();
  return done((async () => {
    for (const id of ids.slice(0, 500)) {
      const r = await decide(s, id, "keep");
      if (!r.ok) return r;
    }
    return { ok: true as const };
  })());
}
