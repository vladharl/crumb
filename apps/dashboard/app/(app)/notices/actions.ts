"use server";

import { may } from "@/lib/permissions";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, items, workspaces, type NoticeConfig } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { seal } from "@/lib/crypto-at-rest";
import { cancelNotice, createNotice, previewNotice, type NoticePreview } from "@/lib/notices/db";
import {
  MAX_PER_MINUTE, NOTICE_STATUSES, cleanBrazeUrl, cleanSfmcSubdomain,
  type NoticeAudience, type NoticeChannel,
} from "@/lib/notices/core";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const canManage = (user: Parameters<typeof may>[0]) => may(user, "requests.edit");
const AUDIENCES: NoticeAudience[] = ["requesters", "accounts"];
const CHANNELS: NoticeChannel[] = ["email", "braze", "sfmc"];

async function itemIn(workspaceId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [r] = await db.select({ id: items.id }).from(items).where(and(eq(items.id, id), eq(items.workspaceId, workspaceId))).limit(1);
  return r ?? null;
}

export async function checkNotice(input: { itemId: string; audience: string; channel: string }): Promise<Result<{ preview: NoticePreview }>> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  if (!AUDIENCES.includes(input.audience as NoticeAudience) || !CHANNELS.includes(input.channel as NoticeChannel)) return { ok: false, error: "bad_input" };
  if (!(await itemIn(workspace.id, input.itemId))) return { ok: false, error: "not_found" };
  return { ok: true, preview: await previewNotice(workspace.id, input.itemId, input.audience as NoticeAudience, input.channel as NoticeChannel) };
}

export async function sendNotice(input: { itemId: string; toStatus: string; audience: string; channel: string; message: string }): Promise<Result<{ id: string; queued: number }>> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  if (!(NOTICE_STATUSES as readonly string[]).includes(input.toStatus)) return { ok: false, error: "bad_status" };
  if (!AUDIENCES.includes(input.audience as NoticeAudience) || !CHANNELS.includes(input.channel as NoticeChannel)) return { ok: false, error: "bad_input" };
  if (!(await itemIn(workspace.id, input.itemId))) return { ok: false, error: "not_found" };
  const r = await createNotice({
    workspace, itemId: input.itemId, toStatus: input.toStatus,
    message: input.message.trim().slice(0, 2000) || null,
    audience: input.audience as NoticeAudience, channel: input.channel as NoticeChannel, createdBy: user.id,
  });
  if (!r.ok) return r;
  revalidatePath("/notices");
  return { ok: true, id: r.notice.id, queued: r.notice.total - r.notice.skipped };
}

export async function stopNotice(id: string): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  if (!(await cancelNotice(workspace.id, id))) return { ok: false, error: "not_found" };
  revalidatePath("/notices");
  return { ok: true };
}

// Admin only. A blank secret keeps the saved one; "remove" clears the tool.
export async function saveNoticeSettings(input: {
  perMinute: number;
  braze: { restUrl: string; apiKey: string; eventName: string } | "remove" | null;
  sfmc: { subdomain: string; clientId: string; clientSecret: string; eventKey: string; accountId: string } | "remove" | null;
}): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "settings.manage")) return { ok: false, error: "admin_only" };
  const cur: NoticeConfig = workspace.notices ?? {};
  const next: NoticeConfig = { ...cur };
  const pm = Math.floor(Number(input.perMinute));
  if (!Number.isFinite(pm) || pm < 1 || pm > MAX_PER_MINUTE) return { ok: false, error: "bad_rate" };
  next.perMinute = pm;

  if (input.braze === "remove") next.braze = null;
  else if (input.braze) {
    const restUrl = cleanBrazeUrl(input.braze.restUrl);
    if (!restUrl) return { ok: false, error: "bad_braze_url" };
    const eventName = input.braze.eventName.trim().slice(0, 100);
    if (!eventName) return { ok: false, error: "bad_event" };
    const key = input.braze.apiKey.trim();
    const apiKey = key ? seal(key) : cur.braze?.apiKey;
    if (!apiKey) return { ok: false, error: "key_required" };
    next.braze = { restUrl, apiKey, eventName };
  }

  if (input.sfmc === "remove") next.sfmc = null;
  else if (input.sfmc) {
    const subdomain = cleanSfmcSubdomain(input.sfmc.subdomain);
    if (!subdomain) return { ok: false, error: "bad_subdomain" };
    const clientId = input.sfmc.clientId.trim().slice(0, 100);
    const eventKey = input.sfmc.eventKey.trim().slice(0, 200);
    if (!clientId || !eventKey) return { ok: false, error: "bad_input" };
    const secret = input.sfmc.clientSecret.trim();
    const clientSecret = secret ? seal(secret) : cur.sfmc?.clientSecret;
    if (!clientSecret) return { ok: false, error: "key_required" };
    const accountId = input.sfmc.accountId.trim().replace(/\D/g, "").slice(0, 20) || null;
    next.sfmc = { subdomain, clientId, clientSecret, eventKey, accountId };
  }

  await db.update(workspaces).set({ notices: next }).where(eq(workspaces.id, workspace.id));
  revalidatePath("/notices");
  revalidatePath("/notices/settings");
  return { ok: true };
}
